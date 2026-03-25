import json
import os
from fastapi import FastAPI, UploadFile, File, Request
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from database import get_db, init_db, row_to_dict
from ingest import ingest_csv, load_classified_json

app = FastAPI(title="Sid's Budget Tracker")
app.mount("/static", StaticFiles(directory=os.path.join(os.path.dirname(__file__), "static")), name="static")
templates = Jinja2Templates(directory=os.path.join(os.path.dirname(__file__), "templates"))


@app.on_event("startup")
def startup():
    init_db()
    # Auto-ingest CSVs if DB is empty
    db = get_db()
    count = db.execute("SELECT COUNT(*) FROM transactions").fetchone()[0]
    db.close()
    if count == 0:
        expenses_dir = os.path.expanduser("~/Downloads/Sids_Expenses")
        if os.path.isdir(expenses_dir):
            for f in os.listdir(expenses_dir):
                if f.lower().endswith(".csv"):
                    path = os.path.join(expenses_dir, f)
                    with open(path) as fh:
                        ingest_csv(fh.read(), filename=f)
        # Load classifications if available
        classified = os.path.join(os.path.dirname(__file__), "classified_transactions.json")
        if os.path.exists(classified):
            load_classified_json(classified)


@app.get("/", response_class=HTMLResponse)
async def index(request: Request):
    return templates.TemplateResponse("index.html", {"request": request})


# --- Transactions API ---

@app.get("/api/transactions")
async def get_transactions(
    category: str = None, source: str = None, person: str = None,
    hobby: str = None, search: str = None,
    month: str = None,  # YYYY-MM
    limit: int = 500, offset: int = 0,
):
    db = get_db()
    where = []
    params = []

    if category:
        where.append("category LIKE ?")
        params.append(f"{category}%")
    if source:
        where.append("source = ?")
        params.append(source)
    if person:
        where.append("people LIKE ?")
        params.append(f'%"{person}"%')
    if hobby:
        where.append("hobby = ?")
        params.append(hobby)
    if search:
        where.append("description LIKE ?")
        params.append(f"%{search}%")
    if month:
        where.append("date LIKE ?")
        params.append(f"{month}%")

    clause = " AND ".join(where) if where else "1=1"
    rows = db.execute(
        f"SELECT * FROM transactions WHERE {clause} ORDER BY date DESC LIMIT ? OFFSET ?",
        params + [limit, offset],
    ).fetchall()
    total = db.execute(f"SELECT COUNT(*) FROM transactions WHERE {clause}", params).fetchone()[0]
    db.close()
    return {"transactions": [row_to_dict(r) for r in rows], "total": total}


@app.put("/api/transactions/{txn_id}")
async def update_transaction(txn_id: int, request: Request):
    body = await request.json()
    db = get_db()
    sets = []
    params = []
    for field in ("category", "hobby", "notes"):
        if field in body:
            sets.append(f"{field} = ?")
            params.append(body[field])
    if "people" in body:
        sets.append("people = ?")
        params.append(json.dumps(body["people"]))
    if sets:
        params.append(txn_id)
        db.execute(f"UPDATE transactions SET {', '.join(sets)} WHERE id = ?", params)
        db.commit()
    db.close()
    return {"ok": True}


# --- Summary API ---

@app.get("/api/summary")
async def get_summary(month: str = None):
    db = get_db()
    where = ""
    params = []
    if month:
        where = "WHERE date LIKE ?"
        params = [f"{month}%"]

    # Exclude cc payments from expense totals
    income = db.execute(
        f"SELECT COALESCE(SUM(amount), 0) FROM transactions {where} {'AND' if where else 'WHERE'} amount > 0 AND category NOT LIKE 'financial:%'",
        params,
    ).fetchone()[0]

    expenses = db.execute(
        f"SELECT COALESCE(SUM(amount), 0) FROM transactions {where} {'AND' if where else 'WHERE'} amount < 0 AND category NOT LIKE 'financial:%'",
        params,
    ).fetchone()[0]

    by_category = db.execute(
        f"""SELECT category, SUM(amount) as total, COUNT(*) as count
            FROM transactions {where} {'AND' if where else 'WHERE'} category NOT LIKE 'financial:%'
            GROUP BY category ORDER BY total ASC""",
        params,
    ).fetchall()

    # Monthly trend
    monthly = db.execute(
        """SELECT strftime('%Y-%m', date) as month,
                  SUM(CASE WHEN amount > 0 AND category NOT LIKE 'financial:%' THEN amount ELSE 0 END) as income,
                  SUM(CASE WHEN amount < 0 AND category NOT LIKE 'financial:%' THEN amount ELSE 0 END) as expenses
           FROM transactions GROUP BY month ORDER BY month"""
    ).fetchall()

    # Hobby breakdown
    hobbies = db.execute(
        f"""SELECT hobby, SUM(amount) as total, COUNT(*) as count
            FROM transactions {where} {'AND' if where else 'WHERE'} hobby IS NOT NULL
            GROUP BY hobby ORDER BY total ASC""",
        params,
    ).fetchall()

    db.close()
    return {
        "income": income,
        "expenses": expenses,
        "net": income + expenses,
        "by_category": [dict(r) for r in by_category],
        "monthly": [dict(r) for r in monthly],
        "hobbies": [dict(r) for r in hobbies],
    }


@app.get("/api/household")
async def get_household(month: str = None):
    db = get_db()
    where = ""
    params = []
    if month:
        where = "WHERE date LIKE ?"
        params = [f"{month}%"]

    household_cats = ("household:%", "housing:therapy")
    rows = db.execute(
        f"""SELECT category, SUM(amount) as total, COUNT(*) as count
            FROM transactions {where}
            {'AND' if where else 'WHERE'} (category LIKE 'household:%' OR category = 'housing:therapy'
            OR people LIKE '%"mom"%')
            GROUP BY category ORDER BY total ASC""",
        params,
    ).fetchall()

    monthly = db.execute(
        """SELECT strftime('%Y-%m', date) as month, SUM(amount) as total
           FROM transactions
           WHERE category LIKE 'household:%' OR people LIKE '%"mom"%'
           GROUP BY month ORDER BY month"""
    ).fetchall()

    db.close()
    return {"categories": [dict(r) for r in rows], "monthly": [dict(r) for r in monthly]}


# --- Upload API ---

@app.post("/api/upload")
async def upload_csv(file: UploadFile = File(...)):
    content = (await file.read()).decode("utf-8")
    result = ingest_csv(content, filename=file.filename)
    return result


@app.post("/api/upload/classify")
async def upload_classify():
    """Re-apply classifications from JSON file."""
    path = os.path.join(os.path.dirname(__file__), "classified_transactions.json")
    if not os.path.exists(path):
        return {"error": "No classified_transactions.json found"}
    result = load_classified_json(path)
    return result


# --- Sticky Notes API ---

@app.get("/api/notes")
async def get_notes():
    db = get_db()
    rows = db.execute("SELECT * FROM sticky_notes ORDER BY created_at").fetchall()
    db.close()
    return [row_to_dict(r) for r in rows]


@app.post("/api/notes")
async def create_note(request: Request):
    body = await request.json()
    db = get_db()
    cur = db.execute(
        """INSERT INTO sticky_notes (title, items, x, y, color)
           VALUES (?, ?, ?, ?, ?)""",
        (body.get("title", ""), json.dumps(body.get("items", [])),
         body.get("x", 100), body.get("y", 100), body.get("color", "#fef3c7")),
    )
    db.commit()
    note_id = cur.lastrowid
    row = db.execute("SELECT * FROM sticky_notes WHERE id = ?", (note_id,)).fetchone()
    db.close()
    return row_to_dict(row)


@app.put("/api/notes/{note_id}")
async def update_note(note_id: int, request: Request):
    body = await request.json()
    db = get_db()
    sets = []
    params = []
    for field in ("title", "x", "y", "width", "height", "color", "collapsed"):
        if field in body:
            sets.append(f"{field} = ?")
            params.append(body[field])
    if "items" in body:
        sets.append("items = ?")
        params.append(json.dumps(body["items"]))
    if sets:
        sets.append("updated_at = datetime('now')")
        params.append(note_id)
        db.execute(f"UPDATE sticky_notes SET {', '.join(sets)} WHERE id = ?", params)
        db.commit()
    db.close()
    return {"ok": True}


@app.delete("/api/notes/{note_id}")
async def delete_note(note_id: int):
    db = get_db()
    db.execute("DELETE FROM sticky_notes WHERE id = ?", (note_id,))
    db.commit()
    db.close()
    return {"ok": True}


# --- Assistance Programs API ---

@app.get("/api/assistance")
async def get_assistance():
    db = get_db()
    rows = db.execute("SELECT * FROM assistance_programs ORDER BY deadline NULLS LAST, created_at").fetchall()
    db.close()
    return [dict(r) for r in rows]


@app.post("/api/assistance")
async def create_assistance(request: Request):
    body = await request.json()
    db = get_db()
    cur = db.execute(
        """INSERT INTO assistance_programs (name, description, amount_owed, deadline, status, notes)
           VALUES (?, ?, ?, ?, ?, ?)""",
        (body["name"], body.get("description", ""), body.get("amount_owed", 0),
         body.get("deadline"), body.get("status", "pending"), body.get("notes", "")),
    )
    db.commit()
    row_id = cur.lastrowid
    row = db.execute("SELECT * FROM assistance_programs WHERE id = ?", (row_id,)).fetchone()
    db.close()
    return dict(row)


@app.put("/api/assistance/{prog_id}")
async def update_assistance(prog_id: int, request: Request):
    body = await request.json()
    db = get_db()
    sets = []
    params = []
    for field in ("name", "description", "amount_owed", "amount_received", "deadline", "status", "notes"):
        if field in body:
            sets.append(f"{field} = ?")
            params.append(body[field])
    if sets:
        sets.append("updated_at = datetime('now')")
        params.append(prog_id)
        db.execute(f"UPDATE assistance_programs SET {', '.join(sets)} WHERE id = ?", params)
        db.commit()
    db.close()
    return {"ok": True}


@app.delete("/api/assistance/{prog_id}")
async def delete_assistance(prog_id: int):
    db = get_db()
    db.execute("DELETE FROM assistance_programs WHERE id = ?", (prog_id,))
    db.commit()
    db.close()
    return {"ok": True}


# --- Available months ---

@app.get("/api/months")
async def get_months():
    db = get_db()
    rows = db.execute(
        "SELECT DISTINCT strftime('%Y-%m', date) as month FROM transactions ORDER BY month DESC"
    ).fetchall()
    db.close()
    return [r["month"] for r in rows]


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app:app", host="127.0.0.1", port=8000, reload=True)

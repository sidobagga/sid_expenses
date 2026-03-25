import csv
import hashlib
import io
import json
from database import get_db


def detect_source(header_line: str) -> str | None:
    h = header_line.lower().strip()
    if h.startswith("transaction date,post date,description,category,type,amount"):
        return "chase_cc"
    if h.startswith("status,date,description,debit,credit"):
        return "chase_checking"
    if h.startswith("trans. date,post date,description,amount,category"):
        return "discover_cc"
    return None


def parse_date(raw: str) -> str:
    """Normalize MM/DD/YYYY or MM-DD-YYYY to YYYY-MM-DD."""
    raw = raw.strip().replace("/", "-")
    parts = raw.split("-")
    if len(parts) == 3:
        if len(parts[0]) == 4:
            return raw
        return f"{parts[2]}-{parts[0].zfill(2)}-{parts[1].zfill(2)}"
    return raw


def make_hash(date: str, desc: str, amount: float, source: str) -> str:
    key = f"{date}|{desc}|{amount:.2f}|{source}"
    return hashlib.sha256(key.encode()).hexdigest()[:16]


def parse_chase_cc(reader) -> list[dict]:
    rows = []
    for r in reader:
        desc = r.get("Description", "").strip()
        amt = float(r.get("Amount", 0))
        date = parse_date(r.get("Transaction Date", ""))
        rows.append({
            "date": date,
            "description": desc,
            "amount": amt,
            "source": "chase_cc",
            "original_category": r.get("Category", "").strip(),
        })
    return rows


def parse_chase_checking(reader) -> list[dict]:
    rows = []
    for r in reader:
        desc = r.get("Description", "").strip().strip('"')
        debit = r.get("Debit", "").strip()
        credit = r.get("Credit", "").strip()
        if debit:
            amt = -float(debit)
        elif credit:
            amt = float(credit)
        else:
            continue
        date = parse_date(r.get("Date", ""))
        rows.append({
            "date": date,
            "description": desc,
            "amount": amt,
            "source": "chase_checking",
            "original_category": "",
        })
    return rows


def parse_discover_cc(reader) -> list[dict]:
    rows = []
    for r in reader:
        desc = r.get("Description", "").strip().strip('"')
        raw_amt = r.get("Amount", "0").strip()
        amt = float(raw_amt)
        # Discover: positive = purchase (we want negative), negative = payment/credit (we want positive)
        amt = -amt
        date = parse_date(r.get("Trans. Date", ""))
        rows.append({
            "date": date,
            "description": desc,
            "amount": amt,
            "source": "discover_cc",
            "original_category": r.get("Category", "").strip().strip('"'),
        })
    return rows


PARSERS = {
    "chase_cc": parse_chase_cc,
    "chase_checking": parse_chase_checking,
    "discover_cc": parse_discover_cc,
}


def ingest_csv(content: str, filename: str = "") -> dict:
    """Parse CSV content, detect source, insert into DB. Returns stats."""
    lines = content.strip().split("\n")
    if not lines:
        return {"error": "Empty file"}

    source = detect_source(lines[0])
    if not source:
        return {"error": f"Unknown CSV format. Header: {lines[0][:100]}"}

    reader = csv.DictReader(io.StringIO(content))
    parser = PARSERS[source]
    rows = parser(reader)

    db = get_db()
    inserted = 0
    skipped = 0

    for row in rows:
        h = make_hash(row["date"], row["description"], row["amount"], row["source"])
        try:
            db.execute(
                """INSERT INTO transactions (date, description, amount, source, original_category, hash)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (row["date"], row["description"], row["amount"], row["source"],
                 row["original_category"], h),
            )
            inserted += 1
        except Exception:
            skipped += 1

    if filename:
        db.execute(
            "INSERT INTO upload_history (filename, source_type, row_count) VALUES (?, ?, ?)",
            (filename, source, inserted),
        )

    db.commit()
    db.close()
    return {"source": source, "total": len(rows), "inserted": inserted, "skipped": skipped}


def load_classified_json(path: str) -> dict:
    """Load pre-classified transactions JSON and update DB records."""
    with open(path) as f:
        data = json.load(f)

    db = get_db()
    updated = 0
    not_found = 0

    for txn in data:
        h = make_hash(txn["date"], txn["description"], txn["amount"], txn["source"])
        people_json = json.dumps(txn.get("people", ["sid"]))
        result = db.execute(
            """UPDATE transactions SET category=?, people=?, hobby=?, notes=?
               WHERE hash=?""",
            (txn.get("category", "other"), people_json,
             txn.get("hobby"), txn.get("notes"), h),
        )
        if result.rowcount > 0:
            updated += 1
        else:
            not_found += 1

    db.commit()
    db.close()
    return {"updated": updated, "not_found": not_found}

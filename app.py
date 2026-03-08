from flask import Flask, request, jsonify, send_from_directory
from flask_cors import CORS
from database import Database
import datetime, os

app = Flask(__name__)
CORS(app)
db = Database()

ADMIN_USER = "admin"
ADMIN_PASS = "admin123"

# ─── STATIC: serve face-api.js model weights ────────────────────────────────────
@app.route('/weights/<path:filename>')
def serve_weights(filename):
    weights_dir = os.path.join(os.path.dirname(__file__), 'weights')
    return send_from_directory(weights_dir, filename)

# ─── AUTH ────────────────────────────────────────────────────────────────────────
@app.route('/login', methods=['POST'])
def login():
    data = request.json
    if data.get('username') == ADMIN_USER and data.get('password') == ADMIN_PASS:
        return jsonify({"success": True})
    return jsonify({"success": False, "message": "Invalid credentials"}), 401

# ─── STATS ───────────────────────────────────────────────────────────────────────
@app.route('/stats', methods=['GET'])
def get_stats():
    all_records = db.get_all_attendance()
    todays = db.get_todays_attendance()
    enrolled = db.get_all_web_users()
    enrolled_count = len(enrolled)
    present_today = sum(1 for r in todays if r['status'] == 'P')
    late_today    = sum(1 for r in todays if r['status'] == 'L')
    rate = round(len(todays) / enrolled_count * 100, 1) if enrolled_count else 0
    return jsonify({
        "total_logs":      len(all_records),
        "today_logs":      len(todays),
        "enrolled_count":  enrolled_count,
        "present_today":   present_today,
        "late_today":      late_today,
        "attendance_rate": rate,
        "unique_students": len(set(r['roll_id'] for r in all_records))
    })

# ─── ATTENDANCE ──────────────────────────────────────────────────────────────────
@app.route('/attendance', methods=['GET'])
def get_attendance():
    date = request.args.get('date')
    records = db.get_attendance_by_date(date) if date else db.get_all_attendance()
    return jsonify(records)

@app.route('/attendance/today', methods=['GET'])
def get_todays():
    return jsonify(db.get_todays_attendance())

@app.route('/attendance/weekly', methods=['GET'])
def get_weekly():
    result = []
    today = datetime.date.today()
    for i in range(6, -1, -1):
        day = today - datetime.timedelta(days=i)
        day_str = day.strftime("%Y-%m-%d")
        records = db.get_attendance_by_date(day_str)
        result.append({
            "date":    day_str,
            "label":   day.strftime("%a"),
            "count":   len(records),
            "present": sum(1 for r in records if r['status'] == 'P'),
            "late":    sum(1 for r in records if r['status'] == 'L')
        })
    return jsonify(result)

@app.route('/attendance/mark', methods=['POST'])
def mark_attendance():
    data = request.json
    name    = data.get('name', '').strip()
    roll_id = data.get('roll_id', '').strip()
    if not name or not roll_id:
        return jsonify({"success": False, "message": "Name and Roll ID required."}), 400
    # Check already marked today
    todays = db.get_todays_attendance()
    if any(r['roll_id'] == roll_id for r in todays):
        return jsonify({"success": False, "already_marked": True,
                        "message": f"{name} already marked today."})
    now = datetime.datetime.now()
    status = "P" if (now.hour < 8 or (now.hour == 8 and now.minute <= 30)) else "L"
    db.log_attendance(name, roll_id, status)
    return jsonify({"success": True, "status": status,
                    "message": f"Attendance marked for {name}",
                    "time": now.strftime("%H:%M:%S")})

# ─── WEB USERS (face-api.js enrollment) ─────────────────────────────────────────
@app.route('/users/face-descriptors', methods=['GET'])
def face_descriptors():
    users = db.get_all_web_users()
    # Only send name, roll_id, descriptors (no extra metadata to keep payload lean)
    return jsonify([{"name": u["name"], "roll_id": u["roll_id"],
                     "descriptors": u["descriptors"]} for u in users])

@app.route('/users', methods=['GET'])
def list_users():
    users = db.get_all_web_users()
    return jsonify([{
        "name": u["name"], "roll_id": u["roll_id"],
        "sample_count": u["sample_count"], "enrolled_at": u.get("enrolled_at", "")
    } for u in users])

@app.route('/users/enroll-web', methods=['POST'])
def enroll_web():
    data = request.json
    name        = data.get('name', '').strip()
    roll_id     = data.get('roll_id', '').strip()
    descriptors = data.get('descriptors', [])
    if not name or not roll_id:
        return jsonify({"success": False, "message": "Name and Roll ID required."}), 400
    if len(descriptors) < 1:
        return jsonify({"success": False, "message": "No face samples provided."}), 400
    if db.get_web_user(roll_id):
        return jsonify({"success": False, "message": f"Roll ID '{roll_id}' already enrolled."}), 409
    db.add_web_user(name, roll_id, descriptors)
    return jsonify({"success": True, "message": f"{name} enrolled with {len(descriptors)} samples."})

@app.route('/users/<roll_id>', methods=['DELETE'])
def delete_user(roll_id):
    result = db.delete_web_user(roll_id)
    if result.deleted_count:
        return jsonify({"success": True})
    return jsonify({"success": False, "message": "User not found."}), 404

# ─── FRONTEND (Static Pages) ─────────────────────────────────────────────────────
@app.route('/')
def serve_index():
    return send_from_directory(os.path.dirname(__file__), 'index.html')

@app.route('/<path:filename>')
def serve_root_files(filename):
    # This serves app_logic.js or any other static asset safely
    file_path = os.path.join(os.path.dirname(__file__), filename)
    if os.path.exists(file_path):
        return send_from_directory(os.path.dirname(__file__), filename)
    return jsonify({"success": False, "message": "Not found"}), 404

if __name__ == '__main__':
    print("="*42)
    print("  Attendance Management Web API")
    print("  http://localhost:5000")
    print("="*42)
    app.run(debug=True, port=5000)

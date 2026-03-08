import pymongo, numpy as np, pickle, datetime, os

class Database:
    def __init__(self, uri=None, db_name="attendance_system"):
        self.uri = uri or os.environ.get("MONGO_URI", "mongodb://localhost:27017/")
        self.client = pymongo.MongoClient(self.uri)
        self.db = self.client[db_name]
        self.users_collection = self.db["users"]
        self.attendance_collection = self.db["attendance"]
        self.web_users_collection = self.db["web_users"]  # face-api.js descriptors

    # ─── DESKTOP USERS (Python face_recognition encodings) ───────────────────────

    def add_user(self, name, roll_id, encodings):
        encoded_data = [pickle.dumps(enc) for enc in encodings]
        self.users_collection.update_one(
            {"roll_id": roll_id},
            {"$set": {"name": name, "roll_id": roll_id, "encodings": encoded_data}},
            upsert=True
        )
        print(f"User {name} ({roll_id}) added/updated in database.")

    def get_all_users(self):
        users = []
        for doc in self.users_collection.find({}):
            encodings = [pickle.loads(enc) for enc in doc["encodings"]]
            users.append({"name": doc["name"], "roll_id": doc["roll_id"], "encodings": encodings})
        return users

    def get_user_by_roll_id(self, roll_id):
        doc = self.users_collection.find_one({"roll_id": roll_id})
        if doc:
            return {"name": doc["name"], "roll_id": doc["roll_id"],
                    "encodings": [pickle.loads(e) for e in doc["encodings"]]}
        return None

    # ─── WEB USERS (face-api.js Float32Array descriptors) ────────────────────────

    def add_web_user(self, name, roll_id, descriptors):
        """descriptors: list of lists (each a 128-d float array from face-api.js)"""
        self.web_users_collection.update_one(
            {"roll_id": roll_id},
            {"$set": {"name": name, "roll_id": roll_id, "descriptors": descriptors,
                      "enrolled_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")}},
            upsert=True
        )
        print(f"Web user {name} ({roll_id}) enrolled.")

    def get_all_web_users(self):
        users = []
        for doc in self.web_users_collection.find({}):
            users.append({
                "name": doc["name"],
                "roll_id": doc["roll_id"],
                "descriptors": doc["descriptors"],
                "enrolled_at": doc.get("enrolled_at", ""),
                "sample_count": len(doc["descriptors"])
            })
        return users

    def get_web_user(self, roll_id):
        return self.web_users_collection.find_one({"roll_id": roll_id})

    def delete_web_user(self, roll_id):
        return self.web_users_collection.delete_one({"roll_id": roll_id})

    # ─── ATTENDANCE ──────────────────────────────────────────────────────────────

    def log_attendance(self, name, roll_id, status):
        now = datetime.datetime.now()
        self.attendance_collection.insert_one({
            "name": name, "roll_id": roll_id, "status": status,
            "timestamp": now, "date": now.strftime("%Y-%m-%d"), "time": now.strftime("%H:%M:%S")
        })
        print(f"Attendance for {name} ({roll_id}) saved.")

    def get_todays_attendance(self):
        return self.get_attendance_by_date(datetime.datetime.now().strftime("%Y-%m-%d"))

    def get_attendance_by_date(self, date_str):
        attendance = []
        for doc in self.attendance_collection.find({"date": date_str}):
            attendance.append({"name": doc["name"], "roll_id": doc["roll_id"],
                               "status": doc["status"], "time": doc["time"], "date": doc["date"]})
        return attendance

    def get_all_attendance(self):
        attendance = []
        for doc in self.attendance_collection.find({}).sort("timestamp", -1):
            attendance.append({"name": doc["name"], "roll_id": doc["roll_id"],
                               "status": doc["status"], "time": doc["time"], "date": doc["date"]})
        return attendance

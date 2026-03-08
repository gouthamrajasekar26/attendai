# AttendAI (Animus 3.0 Edition)

A fully containerized, browser-based biometric attendance system. Features blazing-fast 100% client-side face recognition using advanced neural networks and an immersive gaming/sci-fi aesthetic.

## 🌟 Key Features
- **Zero GPU Required**: The heavy lifting of Facial Recognition & Liveness (Eye-Blink) detection runs natively in the browser via `face-api.js` utilizing WebGL.
- **Biometric Security**: Advanced Liveness Detection sequence prevents spoofing using neural eye-aspect-ratio (EAR) tracking.
- **Serverless Ready**: The backend acts only as a secure API and static file host. Can be deployed on any cheap or free cloud container service.
- **Gamified Elements**: Dynamic badge system (First Sync, Streak, 100% Sync) keeps subjects engaged.
- **Animus Design System**: Beautiful geometry, glowing cyan HUD markers, and immersive typography.

---

## ☁️ How to Deploy Online (100% FREE)

You can easily host this project on the web so anyone can use it from their laptop or phone for free.

### Step 1: Set up a Free Cloud Database
Your data needs to live on the internet. We'll use MongoDB Atlas.
1. Go to [MongoDB Atlas](https://www.mongodb.com/atlas/database) and create a free account.
2. Build a **Free Cluster (M0)**.
3. On the left side, click **Database Access** and "ADD NEW DATABASE USER". Create a secure username/password.
4. On the left side, click **Network Access** and "ADD IP ADDRESS". Select **Allow Access From Anywhere**.
5. Go back to Databases, click **Connect**, select **Drivers** (Python), and copy the **Connection String** (`mongodb+srv://...`). Keep this safe!

### Step 2: Push to GitHub
Upload all these project files (including the heavy `weights/` folder) to a public or private GitHub repository.

### Step 3: Deploy Backend to Render.com
Render is a cloud provider that will host and run our Python backend for absolutely free, no credit card required.

1. Go to [Render.com](https://render.com/) and create a free account.
2. Click **New +** > **Web Service**.
3. Connect your GitHub account and select your repository.
4. Configure the service:
    - **Name**: `attendai-server` (or whatever you like)
    - **Runtime**: `Python 3`
    - **Build Command**: `pip install -r requirements.txt`
    - **Start Command**: `gunicorn app:app`
5. Scroll down to **Environment Variables**, click Add, and type:
    - **Key**: `MONGO_URI`
    - **Value**: *(Paste your MongoDB Atlas connection string from Step 1 here)*.
6. Click **Create Web Service**.

Once Render finishes deploying (it takes 1-3 minutes), they will give you a live `.onrender.com` URL. You can visit that URL on any device, anywhere in the world, and instantly run your biometric scanner!

---

## 🛠️ Local Development

If you just want to run this locally on your own computer:

### Prerequisites:
- Python 3.8+
- Local MongoDB installed and running on `localhost:27017`

### Run Commands:
```bash
# 1. Download Model Weights (Only needed once)
python download_models.py

# 2. Install Dependencies
pip install -r requirements.txt

# 3. Start Server
python app.py
```
After running `app.py`, open your browser and navigate to `http://localhost:5000`.

**Default Admin Login:**
- Username: `admin`
- Password: `admin123`

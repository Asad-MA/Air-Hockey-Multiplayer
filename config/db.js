import mongoose from "mongoose";
import dotenv from "dotenv";
import path from "path";
import dns from "node:dns";

// Fix Node.js DNS resolution for MongoDB Atlas
dns.setServers(["8.8.8.8", "8.8.4.4"]);

// Load environment variables


dotenv.config({ path: path.join("./config/", ".env") });

class Database {
    constructor() {
        this.connect();
    }

    async connect() {
        try {
            await mongoose.connect(process.env.MONGO_URI, {});
            console.log("✅ Database Connected");
        } catch (error) {
            console.error("❌ Database Connection Failed:", error);
            process.exit(1);
        }
    }

    
}

export default new Database();

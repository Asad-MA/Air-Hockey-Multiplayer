import { createClient } from 'redis';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), '.env') });

const redisUrl = process.env.REDIS_URL;

if (!redisUrl) {
    throw new Error('REDIS_URL is required. Add the Redis connection URL to config/.env.');
}

const redisClient = createClient({ url: redisUrl });

redisClient.on('error', (err) => console.error('Redis Client Error:', err, redisUrl));

async function connectRedis() {
    await redisClient.connect();
    console.log('Connected to Redis');
}

export { redisClient, redisClient as client, connectRedis };

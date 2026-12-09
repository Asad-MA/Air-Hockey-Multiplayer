// Server-side settings. Override with environment variables (see .env.example).
export const config = {
    baseUrl: process.env.PUBLIC_HOST || 'localhost',
    gameServerPort: Number(process.env.GAME_SERVER_PORT) || 2567,
    gameServerUrl: process.env.PUBLIC_HOST || 'localhost',
};

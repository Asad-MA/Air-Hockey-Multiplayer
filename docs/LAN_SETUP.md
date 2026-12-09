# Run the game on one PC, play from other devices on the same network

## One-time setup (host PC)
1. Clone the three repos **side by side**: `Air-Hockey-Multiplayer`, `Air-Hockey-Colyseus-Server`, `Air-Hockey-Notifications`. Run `npm install` in each.
2. Start **Redis** on `localhost:6379` (`docker run -p 6379:6379 redis`, Memurai, or WSL).
3. Create the env files from the examples: `Air-Hockey-Multiplayer/config/.env`, `Air-Hockey-Notifications/config/.env`, and `.env.development` in the game server. Use the **same** `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` in all three, and keep `NODE_ENV=development` (Secure cookies are not stored over plain http).
4. MongoDB Atlas: the host PC's public IP must be on the Atlas IP access list. Other players only need to reach the host, not Atlas.
5. Windows Firewall: allow inbound TCP **3001** (web), **2567** (game server), **3005** (notifications) on the Private profile.

## Every run
```
cd Air-Hockey-Multiplayer
npm run lan
```
It prints the addresses, e.g. `http://192.168.1.20:3001`. Other players open that address on their phone/PC (same Wi-Fi/LAN), register, and play. Everything (game server, notifications) is found from the address they opened, so nothing needs editing per network.

## Troubleshooting
- Page loads but the match never starts: port 2567 blocked by the firewall.
- Logged out immediately / no notifications: `NODE_ENV` is `production`, or the JWT secrets differ between services.
- Verification e-mail links use the address the user registered from, so register from the LAN address.

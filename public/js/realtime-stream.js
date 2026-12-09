import { config } from "./config.js";
console.log("Realtime Stream!");
const playerCount = document.getElementById("player-count");

const ws = new WebSocket(`${config.wsProtocol}://${config.baseUrl}:3002`);

ws.onopen = () => {
    console.log("Connected to WebSocket server");
    ws.send("Hello Server!");
};

ws.onmessage = (event) => {
    console.log("Message from server:", event.data);
    const data = JSON.parse(event.data);
    playerCount.innerText = data.message;
};

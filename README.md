Killshot is a 3d browser shooter set in Ghost Town, built with babylonjs, react, websockets and nervos fiber. You drop into free-for-all matches against bots and every elimination settles a ckb micro-bounty over a live fiber payment channel.

To run it locally, copy .env.example to .env if you want to point at your own fiber node, then run npm install and npm run dev. For deployment, railway.json and Dockerfile.fiber package the fiber node and game server together while the frontend builds with vite.

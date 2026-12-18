# Killshot

![Killshot gameplay](screenshot.png)

Killshot is a 3d browser shooter set in Ghost Town, built with babylonjs, react, websockets and nervos fiber. Most crypto games force players through wallet extensions, seed phrases and sign-in walls before a single frame loads. Killshot takes the opposite approach: open the link, pick a loadout and drop straight into a match on desktop or mobile. You can also add it to your home screen as a PWA for fullscreen play.

Players only touch ckb or fiber when they explicitly want to deposit or cash out. In free practice mode you fight against bots at zero risk. In staked mode every player puts up a 50 ckb stake into their own match escrow and every elimination transfers 5 ckb directly from the victim to the killer. Drop to 0 ckb and you are knocked out for that match, finish the timer and whatever remains of your stake plus bounties earned stays in your wallet.

To keep the economy honest without making every player run their own fiber node, the server separates funds across isolated accounts. Player deposits and cashouts sit behind the fiber vault, each wallet gets its own unique ckb deposit address, user testnet refills come from a dedicated faucet pool (locked after a player's first cashout to prevent drain) and the four persistent bots fund their own buy-ins from a separate bot treasury. Fiber invoices handle fast deposits and small payouts while real ckb l1 withdrawals (>= 61 ckb) sign and broadcast through `@ckb-ccc/core`.

Accounts stay frictionless by design. Every player starts with a browser wallet automatically and can back up or restore their balance across devices using an HMAC-signed recovery code inside the wallet sidebar. If a network drops during a staked match the server holds your seat for 60 seconds so you can reconnect without losing your stats or re-paying the buy-in.

For this hackathon version the arena uses four persistent bots as the other players so anyone can test full staked gameplay solo at any time. The full product direction replaces bots with real pvp lobbies, ranked seasons, custom maps and cosmetic loadouts funded by micro-stakes, ported primarily to native mobile apps alongside desktop web.

## Running locally

Copy `.env.example` to `.env` if you want to point at your own fiber node or override pool settings, then run:

```bash
npm install
npm run dev
```

For production, `Dockerfile.fiber` packages the fiber node and game server together (mount a persistent volume at `/data/fiber` and set `DEPOSIT_MASTER_SEED`) while the frontend builds with vite.

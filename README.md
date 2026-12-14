# 🍿 The Movie Game

A party game for picking what to watch on a family trip. One laptop is the host and goes on the TV. Everyone else plays on their phone.

1. **Join:** the TV shows a QR code. Everyone scans it and types their name.
2. **Pick:** each person searches for their movies on their phone (3 by default), picks the right year and can choose a different poster.
3. **Showcase:** the TV turns into a slideshow: plot, cast, rating and a big poster for each pick. Each person pitches their own movies and can click through their slides from their phone.
4. **Vote:** one round per person. Everyone drags that person's movies into order on their phone, from most to least wanted. Votes are counted as ranked choice (instant runoff). Each person also gets a few **vetoes** for the whole game: a vetoed movie can't win, whatever the votes say.
5. **Lineup:** each person ends up with one winning movie.
6. **Watch order:** spin a wheel, pull a slot-machine reel, flip a mystery card, or shuffle a few full watch orders and pick one. The winner's screen shows **where it's streaming**.

| TV: lobby | TV: showcase |
|---|---|
| ![Lobby](docs/lobby.png) | ![Showcase](docs/showcase.png) |
| **TV: vote reveal** | **TV: wheel** |
| ![Reveal](docs/reveal.png) | ![Wheel](docs/wheel.png) |

<img src="docs/phone-vote.png" alt="Phone voting" width="260">

## Running it at the Airbnb

You need [Node.js](https://nodejs.org) 18 or newer on the laptop.

```bash
git clone https://github.com/andresjmorales/the-movie-game.git
```

```bash
cd the-movie-game && npm install
```

```bash
npm start
```

Then open **http://localhost:3000** on the laptop. It opens the host screen. Plug in the HDMI, press **F** for full screen, choose your settings and open the lobby. Phones join by scanning the QR code.

**The phones must be on the same Wi-Fi as the laptop.** The QR code points at the laptop's address on that network (something like `http://192.168.1.23:3000`).

### If phones can't connect

Some rental Wi-Fi keeps devices from seeing each other. Try these, in order:

- **Laptop firewall:** allow Node.js through when your OS asks. On macOS, the prompt appears the first time you run `npm start`.
- **Phone hotspot:** turn on a hotspot on one phone, connect the laptop and the other phones to it, and restart `npm start`.
- **Tunnel:** run `npx cloudflared tunnel --url http://localhost:3000` in a second terminal. Then restart the game with the URL it prints:

  ```bash
  PUBLIC_URL=https://whatever-it-printed.trycloudflare.com npm start
  ```

  The QR code will use that public address, and phones can join over mobile data.

If the laptop has several network adapters (VPN, Docker…), the console lists the other addresses. Use `PUBLIC_URL=http://<address>:3000 npm start` to choose one.

## Settings

Everything is set on the host's first screen. The **⚙︎ Host menu** can change most settings mid-game.

| Setting | Default | What it does |
|---|---|---|
| Movies per person | 3 | 1–5. Locked once people start picking. |
| Vetoes per person | 1 | 0–3, for the **whole game**. Changing your vote in a round gives back the vetoes you used in it. |
| Anonymous vetoes | on | Hides who vetoed what, and how many vetoes others have left. |
| Vote for your own movies | off | When off, you sit out the round for your own movies. |
| Watch-order reveal | Wheel | Wheel, Slot reel, Mystery cards or Shuffle orders. You can also switch on the last screen. |
| TMDB key + region | — | Optional, see below. |

### Better movie data (optional, free)

The game works with no setup: search uses IMDb's public search suggestions and plots come from Wikipedia.

For runtime, genres, rating, age certificate, director, **extra posters to choose from** and **streaming services** on the winner screen, add a free TMDB key:

1. Create an account at [themoviedb.org](https://www.themoviedb.org/signup).
2. Go to **Settings → API** and request a key (the "Developer" option, personal use).
3. Paste either the "API Key" or the "API Read Access Token" into the setup screen. You can also start the game with `TMDB_API_KEY=... npm start`.

Streaming data comes from TMDB, which gets it from JustWatch. Set the 2-letter region to the country you're in (for example `US`, `MX` or `GB`).

Without TMDB, players can still choose a poster: on the movie screen, tap **"Use a different poster image"** and paste an image link.

## Rules in detail

- **Ranked choice:** for each person's movies, everyone's first choices are counted. If one movie has a majority, it wins. If not, the movie with the fewest first choices is knocked out, and those votes go to each voter's next choice. This repeats until one movie has a majority. Ties go to the movie that ranks higher overall (Borda count), then to a coin flip. The TV shows each round.
- **Vetoes:** vetoed movies are out before counting starts. If *every* movie in a round gets vetoed, the one with the fewest vetoes survives.
- **Secrecy:** nobody sees anyone else's picks until the showcase.
- **Late arrivals** can join any time with the same QR code. After picking has closed, they can still vote.
- **Accidents:** the game is saved to `data/game.json`. If the laptop sleeps or the server restarts, run `npm start` again and everyone carries on. Phones remember who they are.

## Host controls

- **← / →**, **Space**, or a presentation clicker (Page Up/Down) moves through the showcase. The person presenting can also tap **Next** on their phone.
- **Space** on the last screen spins the wheel, reel or cards.
- **F** toggles full screen.
- **⚙︎ Host menu:** reorder or remove players, change rules, jump to any stage, or start a new game.

To host from a different device than the one running the server, use the `/host?key=…` link printed in the console.

## Development

```bash
npm test
```

- `server.js`: Express + Socket.IO server, QR code, movie search API
- `lib/game.js`: game state and rules
- `lib/rcv.js`: instant-runoff counting
- `lib/movies.js`: TMDB / IMDb / Wikipedia lookups
- `public/host.*`: TV screen
- `public/play.*`: phone app

There's no build step. The front end is plain HTML, CSS and JavaScript.

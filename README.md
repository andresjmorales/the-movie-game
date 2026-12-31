# 🍿 The Movie Game

A party game for picking what to watch on a family trip. One laptop is the host and goes on the TV. Everyone else plays on their phone.

1. **Join:** the TV shows a QR code. Everyone scans it and types their name (or taps it, if the host already added it).
2. **Pick:** each person searches for their movies on their phone (3 by default), picks the right year and can choose a different poster.
3. **Showcase:** the TV turns into a slideshow: plot, cast, rating and a big poster for each pick. Each person pitches their own movies and can click through their slides and play the trailer from their phone.
4. **Vote:** one round per person. Everyone drags that person's movies into order on their phone, from most to least wanted. Tapping a movie shows its details again. Votes are counted as ranked choice (instant runoff), or by points if you prefer. Each person also gets a few **vetoes** for the whole game: a vetoed movie can't win, whatever the votes say.
5. **Lineup:** each person ends up with one winning movie. Anyone can share the list from their phone.
6. **Watch order:** spin a wheel, pull a slot-machine reel, flip a mystery card, or shuffle a few full watch orders and pick one. The winner's screen shows **where it's streaming**.

| TV: lobby | TV: showcase |
|---|---|
| ![Lobby](docs/lobby.png) | ![Showcase](docs/showcase.png) |
| **TV: vote reveal** | **TV: wheel** |
| ![Reveal](docs/reveal.png) | ![Wheel](docs/wheel.png) |

<img src="docs/phone-vote.png" alt="Phone voting" width="260">

## Running it at the Airbnb

The game runs on your laptop; there's nothing to deploy and nothing to pay for. You need [Node.js](https://nodejs.org) 18 or newer.

```bash
git clone https://github.com/andresjmorales/the-movie-game.git
```

```bash
cd the-movie-game && npm install
```

```bash
npm run tunnel
```

Then open **http://localhost:3000** on the laptop. It opens the host screen. Plug in the HDMI, press **F** for full screen, choose your settings and open the lobby. Phones join by scanning the QR code.

`npm run tunnel` also opens a free [Cloudflare quick tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/). That gives the game a public `https://….trycloudflare.com` link, and the QR code appears once phones can find that link. That usually takes seconds, but Cloudflare can need several minutes; after 30 seconds the QR code offers the same-Wi-Fi address and switches to the public link when it's ready. Phones can then join from any Wi-Fi or over mobile data, with no account needed. The first run downloads the small `cloudflared` program, and the link changes each time you start the game.

### Without the tunnel

`npm start` skips the tunnel. The QR code then points at the laptop's address on the local network (something like `http://192.168.1.23:3000`), so **phones must be on the same Wi-Fi as the laptop**.

If phones can't connect that way:

- **Laptop firewall:** allow Node.js through when your OS asks. On macOS, the prompt appears the first time the game starts.
- **Wi-Fi that blocks devices from seeing each other:** common in rentals. Use `npm run tunnel` instead.
- **Several network adapters (VPN, Docker…):** the console lists the other addresses. Pick one with `PUBLIC_URL=http://<address>:3000 npm start`.

## Settings

Everything is set on the host's first screen, including [groups](#groups). The **⚙︎ Host menu** can change most settings mid-game.

| Setting | Default | What it does |
|---|---|---|
| Movies per person | 3 | 1–5. Locked once someone locks in their picks. |
| Vetoes per person | 1 | 0–3, for the **whole game**. Changing your vote in a round gives back the vetoes you used in it. |
| Anonymous vetoes | on | Hides who vetoed what, and how many vetoes others have left (on the TV too). |
| Vote for your own movies | off | When off, you sit out the round for your own movies. |
| Pick movies together | on | For [groups](#groups): one shared set of movies per group. |
| Vote together | on | For [groups](#groups): one shared ballot per group. |
| Counting votes | Ranked choice | **Ranked choice** or **Points**, see [Rules in detail](#rules-in-detail). Changing it only affects votes that haven't been revealed yet. |
| Reveal winners | After each vote | **After each vote:** the winner is shown right after each person's round. **All at the end:** votes stay secret, then a "big reveal" walks through everyone's winner one by one. |
| Watch-order reveal | Wheel | Wheel, Slot reel, Mystery cards or Shuffle orders. You can also switch on the last screen. |
| TMDB key + region | — | Optional, see below. |

### Groups

Couples, siblings or anyone sharing a phone can play as a group of two or more. On the setup screen, under **Groups**, add everyone's names, tap the ones who belong together and press **Make a group**. When they scan the QR code, they pick their name from a list that shows who they're grouped with. You can also do this once people have joined, with the **👥 Groups** button in the lobby.

Two switches decide what groups share, and you can use either one without the other:

| | Vote together: on | Vote together: off |
|---|---|---|
| **Pick movies together: on** | A group plays as one. | A group pitches one set of movies, and everyone votes for themselves. |
| **Pick movies together: off** | Everyone pitches their own movies, and a group sends in one ballot. | Groups change nothing. |

- **Phones:** one phone per group is enough for anything shared, and more work too. Everyone in the group sees the same picks as they're added, and either phone can lock them in, vote or change the vote. Anyone voting for themselves needs their own phone.
- **A shared ballot counts as one vote**, with one person's vetoes.
- **Your own movies:** a group sits out the round for the movies it picked together. If you vote together but picked separately, your partner casts the group's vote in your round.
- **Changing groups** is only possible before the showcase. From later on, use **⚙︎ Host menu → Jump to → Lobby**. Changing who votes together starts the voting over.

### Better movie data (optional, free)

The game works with no setup: search uses IMDb's public search suggestions and plots come from Wikipedia.

For runtime, genres, rating, age certificate, director, **trailers on the TV**, **extra posters to choose from** and **streaming services** on the winner screen, add a free TMDB key:

1. Create an account at [themoviedb.org](https://www.themoviedb.org/signup).
2. Go to **Settings → API** and request a key (the "Developer" option, personal use).
3. Paste either the "API Key" or the "API Read Access Token" into the setup screen. You can also start the game with `TMDB_API_KEY=... npm start`.

The screen tells you whether TMDB accepted the key. You can add or change it mid-game from the **⚙︎ Host menu**: movies already picked are updated too.

Streaming data comes from TMDB, which gets it from JustWatch. Set the 2-letter region to the country you're in (for example `US`, `MX` or `GB`).

Without TMDB, the trailer button opens a YouTube search, and players can still choose a poster: on the movie screen, tap **"Use a different poster image"** and paste an image link.

## Saved games

Everything is saved on the laptop as you go. If you close the laptop and run `npm start` (or `npm run tunnel`) the next day, the game opens right where you left off, wheel included.

Starting a new game doesn't erase the old one. Games are kept for **7 days**: open **⚙︎ Host menu → Saved games** to resume one, or tap **↩ Or pick up a recent game** on the empty lobby screen. The setup screen also lists recent games.

The **⬇** button downloads a game as a file, and **⬆ Import a game file** loads one back, even on a different laptop. Exported files don't include your TMDB key. To keep games longer than 7 days, start the game with `KEEP_DAYS=30 npm start`.

## Playing again

When everything's been watched, **Play again with the same people** starts a new game with everyone still in, so nobody has to rejoin. It's also in the **⚙︎ Host menu**. The finished game stays in Saved games.

## Rules in detail

- **Ranked choice** (the default): for each person's movies, everyone's first choices are counted. If one movie has a majority, it wins. If not, the movie with the fewest first choices is knocked out, and those votes go to each voter's next choice. This repeats until one movie has a majority. Ties go to the movie that ranks higher overall (Borda count), then to a coin flip. The TV walks through each step of the count. Second choices only matter once your first choice is knocked out.
- **Points:** every ranking gives out points. With 3 movies, a first place is worth 3, second 2 and third 1, and the most points wins. This favors movies everyone likes over a few people's favorite. Vetoed movies get no points, and the others move up. Ties go to the movie with the most first places, then to a coin flip.
- **Vetoes:** vetoed movies are out before counting starts. If *every* movie in a round gets vetoed, the one with the fewest vetoes survives.
- **Same movie twice:** if one movie wins for two people, it's in the lineup once, as a shared pick.
- **Ballots** start in a random order, so submitting without dragging doesn't favor anyone.
- **Secrecy:** nobody sees anyone else's picks until the showcase.
- **Late arrivals** can join any time with the same QR code. After picking has closed, they can still vote.
- **Accidents:** if the laptop sleeps or the server restarts, start it again and everyone carries on. Phones remember who they are. With the tunnel, the link changes on restart: players scan the new QR code and type the same name to get their spot back.

## Host controls

- **→**, **Space** or a presentation clicker (Page Down) presses the main button on every screen: next slide, reveal, next round, spin. **←** (Page Up) goes back in the showcase and the big reveal. The person presenting can also tap **Next** on their phone.
- "We watched it!" always needs a real click. If you clicked it by mistake, press **↩** next to the movie in the lineup.
- **T** plays or stops the trailer.
- **↩ Reopen voting** undoes a reveal that came too early. The votes already in are kept.
- **F** toggles full screen.
- **⚙︎ Host menu:** reorder or remove players, change rules, jump to any stage, or start a new game.

To host from a different device than the one running the server, use the `/host?key=…` link printed in the console.

## Development

```bash
npm test
```

- `server.js`: Express + Socket.IO server, QR code, movie search API
- `lib/game.js`: game state and rules
- `lib/rcv.js`: vote counting (instant runoff and points)
- `lib/movies.js`: TMDB / IMDb / Wikipedia lookups
- `lib/saves.js`: recent games, export and import
- `public/host.*`: TV screen
- `public/play.*`: phone app

There's no build step. The front end is plain HTML, CSS and JavaScript.

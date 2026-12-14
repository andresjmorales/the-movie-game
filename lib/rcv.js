// Ranked-choice (instant-runoff) voting with a Borda-count tiebreak.
//
// candidates: array of candidate ids still in the running (vetoed ones removed)
// ballots:    array of rankings (arrays of candidate ids, most-wanted first)
// rng:        optional () => number in [0,1) for the final coin-flip tiebreak
//
// Returns { winner, rounds: [{ counts: {id: n}, eliminated: id|null }], borda }

function bordaScores(candidates, ballots) {
  const scores = Object.fromEntries(candidates.map((c) => [c, 0]));
  for (const ballot of ballots) {
    const ranked = ballot.filter((c) => c in scores);
    ranked.forEach((c, i) => { scores[c] += candidates.length - i; });
  }
  return scores;
}

function runInstantRunoff(candidates, ballots, rng = Math.random) {
  const borda = bordaScores(candidates, ballots);
  const rounds = [];
  if (candidates.length === 0) return { winner: null, rounds, borda };

  let remaining = [...candidates];
  while (true) {
    const counts = Object.fromEntries(remaining.map((c) => [c, 0]));
    let active = 0;
    for (const ballot of ballots) {
      const top = ballot.find((c) => c in counts);
      if (top !== undefined) { counts[top] += 1; active += 1; }
    }

    if (remaining.length === 1) {
      rounds.push({ counts, eliminated: null });
      return { winner: remaining[0], rounds, borda };
    }

    // Majority of ballots that still express a preference wins outright.
    const leader = remaining.reduce((a, b) => (counts[b] > counts[a] ? b : a));
    if (active > 0 && counts[leader] * 2 > active) {
      rounds.push({ counts, eliminated: null });
      return { winner: leader, rounds, borda };
    }

    // Eliminate the weakest: fewest first choices, then lowest Borda, then coin flip.
    const minCount = Math.min(...remaining.map((c) => counts[c]));
    let weakest = remaining.filter((c) => counts[c] === minCount);
    if (weakest.length > 1) {
      const minBorda = Math.min(...weakest.map((c) => borda[c]));
      weakest = weakest.filter((c) => borda[c] === minBorda);
    }

    // If everyone left is tied on everything, pick a winner at random among them.
    if (weakest.length === remaining.length) {
      rounds.push({ counts, eliminated: null, coinFlip: true });
      const winner = remaining[Math.floor(rng() * remaining.length)];
      return { winner, rounds, borda };
    }

    const eliminated = weakest[Math.floor(rng() * weakest.length)];
    rounds.push({ counts, eliminated });
    remaining = remaining.filter((c) => c !== eliminated);
  }
}

module.exports = { runInstantRunoff, bordaScores };

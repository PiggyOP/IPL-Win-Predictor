import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const root = process.cwd();
const inputDir = path.join(root, "ipl_json");
const outputDir = path.join(root, "public");
const outputFile = path.join(outputDir, "model-data.json");

const aliases = new Map([
  ["Royal Challengers Bangalore", "Royal Challengers Bengaluru"],
  ["Royal Challengers Bengaluru", "Royal Challengers Bengaluru"],
  ["Kings XI Punjab", "Punjab Kings"],
  ["Delhi Daredevils", "Delhi Capitals"],
  ["Rising Pune Supergiant", "Rising Pune Supergiants"],
]);

const normTeam = (team) => aliases.get(team) ?? team;
const isLegal = (delivery) => !delivery.extras?.wides && !delivery.extras?.noballs;
const isDismissal = (wicket) =>
  wicket && !["retired hurt", "retired not out"].includes(wicket.kind);

function inningsTotal(innings) {
  return innings.overs.reduce(
    (sum, over) =>
      sum + over.deliveries.reduce((inner, ball) => inner + ball.runs.total, 0),
    0
  );
}

function inningsLegalBalls(innings) {
  return innings.overs.reduce(
    (sum, over) => sum + over.deliveries.filter(isLegal).length,
    0
  );
}

function overTextFromBalls(balls) {
  return `${Math.floor(balls / 6)}.${balls % 6}`;
}

function emptyRecord() {
  return { played: 0, wins: 0 };
}

const states = [];
const teams = new Map();
const teamStats = new Map();
const headToHead = new Map();
const matches = [];
let skipped = 0;

function teamId(team) {
  const canonical = normTeam(team);
  if (!teams.has(canonical)) teams.set(canonical, teams.size);
  return teams.get(canonical);
}

function statFor(team) {
  const canonical = normTeam(team);
  if (!teamStats.has(canonical)) {
    teamStats.set(canonical, {
      battingFirst: emptyRecord(),
      chasing: emptyRecord(),
      defending: emptyRecord(),
      overall: emptyRecord(),
      recent: [],
    });
  }
  return teamStats.get(canonical);
}

function addResult(record, won) {
  record.played += 1;
  if (won) record.wins += 1;
}

function h2hKey(chaser, defender) {
  return `${normTeam(chaser)}|||${normTeam(defender)}`;
}

const files = (await readdir(inputDir)).filter((file) => file.endsWith(".json"));

for (const file of files) {
  const full = path.join(inputDir, file);
  const match = JSON.parse(await readFile(full, "utf8"));
  const innings = match.innings ?? [];
  const outcome = match.info?.outcome;
  const winner = outcome?.winner ? normTeam(outcome.winner) : null;
  const method = outcome?.method;

  if (innings.length < 2 || !winner || method || outcome?.result === "no result") {
    skipped += 1;
    continue;
  }

  const first = innings[0];
  const second = innings[1];
  const firstTeam = normTeam(first.team);
  const chaser = normTeam(second.team);
  const defender = firstTeam;
  const target = inningsTotal(first) + 1;
  const secondBalls = inningsLegalBalls(second);

  if (target < 50 || target > 350 || secondBalls === 0) {
    skipped += 1;
    continue;
  }

  const chaserWon = winner === chaser;
  const firstWon = winner === firstTeam;
  const date = match.info?.dates?.[0] ?? "";
  const venue = match.info?.venue ?? "";
  const matchIndex = matches.length;

  addResult(statFor(firstTeam).battingFirst, firstWon);
  addResult(statFor(firstTeam).defending, firstWon);
  addResult(statFor(firstTeam).overall, firstWon);
  addResult(statFor(chaser).chasing, chaserWon);
  addResult(statFor(chaser).overall, chaserWon);
  statFor(firstTeam).recent.push({ date, won: firstWon });
  statFor(chaser).recent.push({ date, won: chaserWon });

  const key = h2hKey(chaser, defender);
  if (!headToHead.has(key)) headToHead.set(key, emptyRecord());
  addResult(headToHead.get(key), chaserWon);

  let score = 0;
  let wickets = 0;
  let legalBalls = 0;
  const chaserId = teamId(chaser);
  const defenderId = teamId(defender);

  states.push([
    120,
    target,
    0,
    target,
    chaserId,
    defenderId,
    chaserWon ? 1 : 0,
    matchIndex,
  ]);

  for (const over of second.overs) {
    for (const delivery of over.deliveries) {
      score += delivery.runs.total;
      wickets += (delivery.wickets ?? []).filter(isDismissal).length;
      if (isLegal(delivery)) legalBalls += 1;

      if (!isLegal(delivery)) continue;
      const ballsRemaining = Math.max(0, 120 - legalBalls);
      const runsNeeded = Math.max(0, target - score);
      states.push([
        ballsRemaining,
        runsNeeded,
        Math.min(10, wickets),
        target,
        chaserId,
        defenderId,
        chaserWon ? 1 : 0,
        matchIndex,
      ]);
    }
  }

  matches.push({
    date,
    venue,
    firstTeam,
    chaser,
    target,
    winner,
    chaseScore: inningsTotal(second),
    chaseOvers: overTextFromBalls(secondBalls),
  });
}

const teamNames = [...teams.entries()]
  .sort((a, b) => a[1] - b[1])
  .map(([name]) => name);

const teamSummary = {};
for (const [team, stats] of teamStats.entries()) {
  const recent = stats.recent
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-12);
  teamSummary[team] = {
    overall: stats.overall,
    battingFirst: stats.battingFirst,
    chasing: stats.chasing,
    defending: stats.defending,
    recent: {
      played: recent.length,
      wins: recent.filter((entry) => entry.won).length,
    },
  };
}

const h2hSummary = {};
for (const [key, record] of headToHead.entries()) {
  h2hSummary[key] = record;
}

await mkdir(outputDir, { recursive: true });
await writeFile(
  outputFile,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      source: "Cricsheet Indian Premier League JSON archive",
      stateColumns: [
        "ballsRemaining",
        "runsNeeded",
        "wicketsLost",
        "target",
        "chaserId",
        "defenderId",
        "chaserWon",
        "matchIndex",
      ],
      teams: teamNames,
      states,
      teamSummary,
      headToHead: h2hSummary,
      matches,
      meta: {
        files: files.length,
        matches: matches.length,
        states: states.length,
        skipped,
      },
    },
    null,
    0
  )
);

console.log(
  `Wrote ${states.length.toLocaleString()} chase states from ${matches.length.toLocaleString()} IPL matches to ${outputFile}`
);

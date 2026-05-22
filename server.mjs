import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(__dirname, "public");
const port = Number(process.env.PORT || 4173);

const liveSources = [
  {
    name: "ESPN Cricinfo",
    url: "https://www.espncricinfo.com/series/ipl-2026-1510719/sunrisers-hyderabad-vs-royal-challengers-bengaluru-67th-match-1529310/live-cricket-score",
    parser: parseEspnCricinfo,
  },
];

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function plainText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function parseOvers(value) {
  const [overs, rawBalls] = value.split(".").map(Number);
  const balls = rawBalls ?? 0;
  return overs * 6 + balls;
}

function oversFromBalls(balls) {
  return `${Math.floor(balls / 6)}.${balls % 6}`;
}

function parseScore(score, wickets, overs) {
  return {
    runs: Number(score),
    wickets: Number(wickets),
    overs,
    balls: parseOvers(overs),
  };
}

function parseEspnCricinfo(html, source) {
  const text = plainText(html);
  const pattern =
    /Sunrisers Hyderabad\s+(\d+)\/(\d+)\s+Royal Challengers Bengaluru\s+\((\d+(?:\.\d+)?)\/20 ov,\s*T:(\d+)\)\s+(\d+)\/(\d+)\s+RCB need\s+(\d+)\s+runs in\s+(\d+)\s+balls/i;
  const match = text.match(pattern);
  if (!match) throw new Error("ESPN Cricinfo score pattern was not found");

  const first = parseScore(match[1], match[2], "20.0");
  const second = parseScore(match[5], match[6], match[3]);
  const target = Number(match[4]);
  const runsNeeded = Number(match[7]);
  const ballsRemaining = Number(match[8]);
  const winProb = text.match(/Win Probability\s+SRH\s+([\d.]+)\s*%\s+RCB\s+([\d.]+)\s*%/i);

  return {
    ...buildLivePayload({
      status: text.includes("Live") ? "Play In Progress" : "Live",
      first,
      second,
      equation: `Royal Challengers Bengaluru need ${runsNeeded} runs in ${ballsRemaining} balls`,
      sourceName: source.name,
      sourceUrl: source.url,
    }),
    target,
    externalWinProbability: winProb
      ? {
          source: source.name,
          defending: Number(winProb[1]) / 100,
          chasing: Number(winProb[2]) / 100,
        }
      : null,
  };
}

function buildLivePayload({ status, first, second, equation, sourceName, sourceUrl }) {
  const target = first.runs + 1;
  const ballsRemaining = Math.max(0, 120 - second.balls);
  const runsNeeded = Math.max(0, target - second.runs);
  const requiredRate = ballsRemaining > 0 ? (runsNeeded * 6) / ballsRemaining : null;

  return {
    status,
    match: "Sunrisers Hyderabad vs Royal Challengers Bengaluru",
    venue: "Rajiv Gandhi International Stadium, Hyderabad",
    date: "2026-05-22",
    battingFirst: "Sunrisers Hyderabad",
    chasing: "Royal Challengers Bengaluru",
    defending: "Sunrisers Hyderabad",
    innings: {
      first,
      second,
    },
    target,
    equation:
      equation ||
      `Royal Challengers Bengaluru need ${runsNeeded} runs in ${ballsRemaining} balls`,
    derived: {
      runsNeeded,
      ballsRemaining,
      requiredRate,
      currentRate: second.balls > 0 ? (second.runs * 6) / second.balls : 0,
      oversCompleted: oversFromBalls(second.balls),
    },
    source: {
      name: sourceName,
      url: sourceUrl,
    },
    fetchedAt: new Date().toISOString(),
  };
}

function parseNdtv(html, source) {
  const text = plainText(html);
  const pattern =
    /Sunrisers Hyderabad\s+(\d+)\/(\d+)\s+\((\d+\.\d+)\/20\)\s+Royal Challengers Bengaluru\s+(\d+)\/(\d+)\s+\((\d+\.\d+)\/20\)/i;
  const match = text.match(pattern);
  if (!match) throw new Error("NDTV score pattern was not found");
  const equation = text.match(
    /(Royal Challengers Bengaluru need \d+ runs in \d+ balls at [\d.]+ rpo)/i
  )?.[1];

  return buildLivePayload({
    status: text.includes("Play In Progress") ? "Play In Progress" : "Live",
    first: parseScore(match[1], match[2], match[3]),
    second: parseScore(match[4], match[5], match[6]),
    equation,
    sourceName: source.name,
    sourceUrl: source.url,
  });
}

function parseIndianExpress(html, source) {
  const text = plainText(html);
  const status = text.includes("Play In Progress") ? "Play In Progress" : "Live";
  const firstMatch = text.match(/SRH\s+(\d+)\/(\d+)\s+\(\s*(\d+\.\d+)\s*\)/i);
  const secondMatch = text.match(/RCB\s+(\d+)\/(\d+)\s+\(\s*(\d+\.\d+)\s*\)/i);
  const equation = text.match(
    /(Royal Challengers Bengaluru need \d+ runs in \d+ balls at [\d.]+ rpo)/i
  )?.[1];

  if (!firstMatch || !secondMatch) {
    const title = html.match(/<title>(.*?)<\/title>/i)?.[1] ?? "";
    const titleScore = title.match(
      /Royal Challengers Bengaluru:\s*(\d+)\/(\d+)\((\d+\.\d+)\)/i
    );
    const srhScore = text.match(/Sunrisers Hyderabad\s+(\d+)\/(\d+)\s+\(\s*(\d+\.\d+)\s*\)/i);
    if (!titleScore || !srhScore) {
      throw new Error("Indian Express score pattern was not found");
    }
    return buildLivePayload({
      status,
      first: parseScore(srhScore[1], srhScore[2], srhScore[3]),
      second: parseScore(titleScore[1], titleScore[2], titleScore[3]),
      equation,
      sourceName: source.name,
      sourceUrl: source.url,
    });
  }

  return buildLivePayload({
    status,
    first: parseScore(firstMatch[1], firstMatch[2], firstMatch[3]),
    second: parseScore(secondMatch[1], secondMatch[2], secondMatch[3]),
    equation,
    sourceName: source.name,
    sourceUrl: source.url,
  });
}

async function fetchLiveScore() {
  const errors = [];
  const scores = [];
  for (const source of liveSources) {
    try {
      const freshUrl = new URL(source.url);
      freshUrl.searchParams.set("_codex_refresh", String(Date.now()));
      const response = await fetch(freshUrl, {
        headers: {
          "user-agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/125 Safari/537.36",
          accept: "text/html,application/xhtml+xml",
          "cache-control": "no-cache",
          pragma: "no-cache",
        },
      });
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      const html = await response.text();
      scores.push(source.parser(html, source));
    } catch (error) {
      errors.push(`${source.name}: ${error.message}`);
    }
  }

  if (scores.length) {
    return scores.sort((left, right) => {
      const ballDiff = right.innings.second.balls - left.innings.second.balls;
      if (ballDiff) return ballDiff;
      return right.innings.second.runs - left.innings.second.runs;
    })[0];
  }

  const failure = new Error("Live score unavailable");
  failure.details = errors;
  throw failure;
}

async function serveStatic(request, response) {
  const url = new URL(request.url, `http://${request.headers.host}`);
  let filePath = decodeURIComponent(url.pathname);
  if (filePath === "/") filePath = "/index.html";
  const resolved = path.normalize(path.join(publicDir, filePath));

  if (!resolved.startsWith(publicDir)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  try {
    const fileStat = await stat(resolved);
    if (!fileStat.isFile()) throw new Error("Not a file");
    const body = await readFile(resolved);
    response.writeHead(200, {
      "content-type": mime[path.extname(resolved)] || "application/octet-stream",
      "cache-control": path.extname(resolved) === ".json" ? "no-store" : "public, max-age=60",
    });
    response.end(body);
  } catch {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  if (url.pathname === "/api/live-score") {
    try {
      const score = await fetchLiveScore();
      response.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(JSON.stringify({ ok: true, score }));
    } catch (error) {
      response.writeHead(503, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(
        JSON.stringify({
          ok: false,
          error: error.message,
          details: error.details ?? [],
          fetchedAt: new Date().toISOString(),
        })
      );
    }
    return;
  }

  await serveStatic(request, response);
});

server.listen(port, () => {
  console.log(`SRH-RCB win predictor running at http://localhost:${port}`);
});

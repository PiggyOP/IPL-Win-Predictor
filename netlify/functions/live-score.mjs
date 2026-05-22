const source = {
  name: "ESPN Cricinfo",
  url: "https://www.espncricinfo.com/series/ipl-2026-1510719/sunrisers-hyderabad-vs-royal-challengers-bengaluru-67th-match-1529310/live-cricket-score",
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

function buildLivePayload({ status, first, second, equation }) {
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
    innings: { first, second },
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
      name: source.name,
      url: source.url,
    },
    fetchedAt: new Date().toISOString(),
  };
}

function parseEspnCricinfo(html) {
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

export async function handler() {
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
    const score = parseEspnCricinfo(await response.text());

    return {
      statusCode: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
      body: JSON.stringify({ ok: true, score }),
    };
  } catch (error) {
    return {
      statusCode: 503,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
      body: JSON.stringify({
        ok: false,
        error: "Live score unavailable",
        details: [`${source.name}: ${error.message}`],
        fetchedAt: new Date().toISOString(),
      }),
    };
  }
}

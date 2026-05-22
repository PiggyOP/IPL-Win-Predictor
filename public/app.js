const els = {
  liveEquation: document.querySelector("#live-equation"),
  liveState: document.querySelector("#live-state"),
  autoRefreshLine: document.querySelector("#auto-refresh-line"),
  refreshButton: document.querySelector("#refresh-button"),
  blockedPanel: document.querySelector("#blocked-panel"),
  blockedDetail: document.querySelector("#blocked-detail"),
  predictorPanel: document.querySelector("#predictor-panel"),
  scoreGrid: document.querySelector("#score-grid"),
  srhScore: document.querySelector("#srh-score"),
  rcbScore: document.querySelector("#rcb-score"),
  targetScore: document.querySelector("#target-score"),
  requiredRate: document.querySelector("#required-rate"),
  sourceLine: document.querySelector("#source-line"),
  sampleLine: document.querySelector("#sample-line"),
  modelExplanation: document.querySelector("#model-explanation"),
  rcbProbability: document.querySelector("#rcb-probability"),
  srhProbability: document.querySelector("#srh-probability"),
  rcbBar: document.querySelector("#rcb-bar"),
  srhBar: document.querySelector("#srh-bar"),
  firstTotal: document.querySelector("#first-total"),
  totalSlider: document.querySelector("#total-slider"),
  totalDown: document.querySelector("#total-down"),
  totalUp: document.querySelector("#total-up"),
  targetNote: document.querySelector("#target-note"),
  scenarioLine: document.querySelector("#scenario-line"),
  oversLine: document.querySelector("#overs-line"),
  runsNeeded: document.querySelector("#runs-needed"),
  ballsLeft: document.querySelector("#balls-left"),
  wicketsLost: document.querySelector("#wickets-lost"),
  currentRate: document.querySelector("#current-rate"),
  teamStats: document.querySelector("#team-stats"),
  similarityLine: document.querySelector("#similarity-line"),
  similarList: document.querySelector("#similar-list"),
};

let model;
let live;
let adjustedFirstTotal = null;
let refreshInFlight = false;
let nextRefreshAt = null;

const refreshEveryMs = 10_000;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const pct = (value) => `${Math.round(value * 100)}%`;
const rate = (value) => (Number.isFinite(value) ? value.toFixed(2) : "--");
const statPct = (record) =>
  record?.played ? `${Math.round((record.wins / record.played) * 100)}% (${record.wins}/${record.played})` : "No sample";
const sigmoid = (value) => 1 / (1 + Math.exp(-value));

function scoreText(score) {
  return `${score.runs}/${score.wickets} (${score.overs})`;
}

function setBlocked(message, details = []) {
  els.blockedPanel.classList.remove("is-hidden");
  els.predictorPanel.classList.add("is-hidden");
  els.scoreGrid.classList.add("blocked");
  els.liveState.textContent = "Live unavailable";
  els.liveState.classList.add("error");
  els.liveEquation.textContent = message;
  els.blockedDetail.textContent = details.join(" · ");
  els.autoRefreshLine.textContent = "Retrying every 10s";
}

function setReady() {
  els.blockedPanel.classList.add("is-hidden");
  els.predictorPanel.classList.remove("is-hidden");
  els.scoreGrid.classList.remove("blocked");
  els.liveState.classList.remove("error");
}

function teamRecord(team) {
  return model.teamSummary[team] ?? {};
}

function headToHeadRecord(chaser, defender) {
  return model.headToHead[`${chaser}|||${defender}`] ?? { played: 0, wins: 0 };
}

function blendedTeamProbability(chaser, defender) {
  const chaserRecord = teamRecord(chaser);
  const defenderRecord = teamRecord(defender);
  const h2h = headToHeadRecord(chaser, defender);

  const chase = chaserRecord.chasing?.played
    ? chaserRecord.chasing.wins / chaserRecord.chasing.played
    : 0.5;
  const defendAsChaserWin = defenderRecord.defending?.played
    ? 1 - defenderRecord.defending.wins / defenderRecord.defending.played
    : 0.5;
  const recent = chaserRecord.recent?.played
    ? chaserRecord.recent.wins / chaserRecord.recent.played
    : 0.5;
  const h2hRate = h2h.played ? h2h.wins / h2h.played : 0.5;

  return chase * 0.36 + defendAsChaserWin * 0.28 + recent * 0.18 + h2hRate * 0.18;
}

function predictWin(input) {
  const { ballsRemaining, runsNeeded, wicketsLost, target, chaser, defender } = input;
  if (runsNeeded <= 0) return { probability: 1, effectiveSample: 1, nearest: [] };
  if (wicketsLost >= 10 || ballsRemaining <= 0) {
    return { probability: 0, effectiveSample: 1, nearest: [] };
  }

  const chaserId = model.teams.indexOf(chaser);
  const defenderId = model.teams.indexOf(defender);
  const requiredRate = ballsRemaining > 0 ? (runsNeeded * 6) / ballsRemaining : 99;
  const nearest = [];
  let weightedWins = 0;
  let totalWeight = 0;

  for (const state of model.states) {
    const stateRequiredRate = state[0] > 0 ? (state[1] * 6) / state[0] : 99;
    const dr = (runsNeeded - state[1]) / 24;
    const db = (ballsRemaining - state[0]) / 18;
    const dw = (wicketsLost - state[2]) / 1.8;
    const dt = (target - state[3]) / 34;
    const drr = (requiredRate - stateRequiredRate) / 2.1;
    const teamBoost =
      (state[4] === chaserId ? 1.18 : 1) * (state[5] === defenderId ? 1.1 : 1);
    const distance = dr * dr + db * db + dw * dw + dt * dt + drr * drr;
    const weight = Math.exp(-distance / 2) * teamBoost;

    if (weight < 0.02) continue;
    weightedWins += weight * state[6];
    totalWeight += weight;

    if (nearest.length < 28 || weight > nearest[nearest.length - 1].weight) {
      nearest.push({ state, weight, distance });
      nearest.sort((a, b) => b.weight - a.weight);
      if (nearest.length > 28) nearest.pop();
    }
  }

  const stateProbability = totalWeight ? weightedWins / totalWeight : 0.5;
  const teamProbability = blendedTeamProbability(chaser, defender);
  const confidence = clamp(totalWeight / 250, 0.45, 0.82);
  let probability = clamp(
    stateProbability * confidence + teamProbability * (1 - confidence),
    0,
    1
  );
  const wicketsInHand = Math.max(0, 10 - wicketsLost);
  const pressureProbability = sigmoid(
    5.05 - requiredRate * 0.66 + wicketsInHand * 0.18 + ballsRemaining * 0.012
  );

  if (requiredRate >= 12) {
    probability = Math.min(probability, pressureProbability);
  } else {
    probability = clamp(probability * 0.85 + pressureProbability * 0.15, 0, 1);
  }

  return {
    probability,
    stateProbability,
    teamProbability,
    pressureProbability,
    effectiveSample: Math.round(totalWeight),
    nearest,
  };
}

function applyLiveScoreConstraint(prediction, baseline, deltaRuns, ballsRemaining) {
  if (deltaRuns === 0) return prediction;

  const runScale = ballsRemaining <= 36 ? 9 : ballsRemaining <= 72 ? 16 : 24;
  let constrained = prediction.probability;

  if (deltaRuns > 0) {
    const cap = baseline.probability * Math.exp(-deltaRuns / runScale);
    constrained = Math.min(constrained, cap);
  } else {
    constrained = Math.max(constrained, baseline.probability);
  }

  return {
    ...prediction,
    probability: clamp(constrained, 0, 1),
    constrainedByLiveScore: true,
  };
}

function updateTeamStats() {
  const rcb = teamRecord("Royal Challengers Bengaluru");
  const srh = teamRecord("Sunrisers Hyderabad");
  const h2h = headToHeadRecord("Royal Challengers Bengaluru", "Sunrisers Hyderabad");

  els.teamStats.innerHTML = [
    ["RCB chasing wins", statPct(rcb.chasing)],
    ["SRH defending wins", statPct(srh.defending)],
    ["RCB recent IPL form", statPct(rcb.recent)],
    ["RCB chasing vs SRH", statPct(h2h)],
  ]
    .map(
      ([label, value]) =>
        `<div class="stat-card"><span>${label}</span><strong>${value}</strong></div>`
    )
    .join("");
}

function updateSimilar(nearest) {
  const seen = new Set();
  const cards = [];

  for (const item of nearest) {
    const match = model.matches[item.state[7]];
    if (!match || seen.has(item.state[7])) continue;
    seen.add(item.state[7]);
    const won = match.winner === match.chaser;
    cards.push(`
      <div class="similar-card">
        <div>
          <span>${match.date} · Target ${match.target}</span>
          <strong>${match.chaser} ${match.chaseScore} in ${match.chaseOvers} overs</strong>
          <span>${match.venue}</span>
        </div>
        <div class="result">${won ? "Chased" : "Defended"}</div>
      </div>
    `);
    if (cards.length === 4) break;
  }

  els.similarList.innerHTML = cards.join("") || `<div class="similar-card"><strong>No close matches</strong></div>`;
}

function renderPrediction() {
  if (!model || !live) return;

  const liveFirstTotal = live.innings.first.runs;
  const firstTotal = adjustedFirstTotal ?? liveFirstTotal;
  const target = firstTotal + 1;
  const liveTarget = liveFirstTotal + 1;
  const second = live.innings.second;
  const ballsRemaining = Math.max(0, 120 - second.balls);
  const runsNeeded = Math.max(0, target - second.runs);
  const liveRunsNeeded = Math.max(0, liveTarget - second.runs);
  const requiredRate = ballsRemaining > 0 ? (runsNeeded * 6) / ballsRemaining : null;
  const liveRequiredRate =
    ballsRemaining > 0 ? (liveRunsNeeded * 6) / ballsRemaining : null;

  const rawPrediction = predictWin({
    ballsRemaining,
    runsNeeded,
    wicketsLost: second.wickets,
    target,
    chaser: live.chasing,
    defender: live.defending,
  });
  const liveBaseline = predictWin({
    ballsRemaining,
    runsNeeded: liveRunsNeeded,
    wicketsLost: second.wickets,
    target: liveTarget,
    chaser: live.chasing,
    defender: live.defending,
  });
  const prediction = applyLiveScoreConstraint(
    rawPrediction,
    liveBaseline,
    target - liveTarget,
    ballsRemaining
  );

  const rcb = prediction.probability;
  const srh = 1 - rcb;

  els.srhScore.textContent = scoreText(live.innings.first);
  els.rcbScore.textContent = scoreText(second);
  els.targetScore.textContent = String(liveTarget);
  els.requiredRate.textContent = rate(liveRequiredRate);
  els.liveEquation.textContent =
    live.equation || `${live.chasing} need ${liveRunsNeeded} from ${ballsRemaining} balls`;
  const benchmark = live.externalWinProbability
    ? ` · ESPN RCB ${pct(live.externalWinProbability.chasing)}`
    : "";
  els.sourceLine.textContent = `Live from ${live.source.name} · ${new Date(live.fetchedAt).toLocaleTimeString()}${benchmark}`;
  els.sampleLine.textContent = `${model.meta.matches.toLocaleString()} IPL matches · ${prediction.effectiveSample.toLocaleString()} weighted states`;
  const equationLabel = firstTotal === liveFirstTotal ? "Live equation" : "Edited-total scenario";
  els.modelExplanation.textContent = `${equationLabel}: ${runsNeeded} needed from ${ballsRemaining} balls with ${10 - second.wickets} wickets left. Similar IPL states say RCB ${pct(prediction.stateProbability ?? rcb)}, team history says ${pct(prediction.teamProbability ?? rcb)}, required-rate pressure says ${pct(prediction.pressureProbability ?? rcb)}${live.externalWinProbability ? `, and ESPN says ${pct(live.externalWinProbability.chasing)}` : ""}. Final predictor: RCB ${pct(rcb)}.`;
  els.rcbProbability.textContent = pct(rcb);
  els.srhProbability.textContent = pct(srh);
  els.rcbBar.style.width = pct(rcb);
  els.srhBar.style.width = pct(srh);
  els.targetNote.textContent = firstTotal === liveFirstTotal ? "Live total" : `${firstTotal - liveFirstTotal > 0 ? "+" : ""}${firstTotal - liveFirstTotal} from live`;
  els.scenarioLine.textContent = `Using ${firstTotal}/${live.innings.first.wickets} as the first-innings score, RCB are chasing ${target}.`;
  els.oversLine.textContent = `${second.overs} overs`;
  els.runsNeeded.textContent = String(runsNeeded);
  els.ballsLeft.textContent = String(ballsRemaining);
  els.wicketsLost.textContent = String(second.wickets);
  els.currentRate.textContent = rate(second.balls > 0 ? (second.runs * 6) / second.balls : 0);
  els.firstTotal.value = String(firstTotal);
  els.totalSlider.value = String(clamp(firstTotal, Number(els.totalSlider.min), Number(els.totalSlider.max)));
  els.similarityLine.textContent = `State ${pct(prediction.stateProbability ?? rcb)} · Team ${pct(prediction.teamProbability ?? rcb)} · Pressure ${pct(prediction.pressureProbability ?? rcb)}`;

  updateTeamStats();
  updateSimilar(prediction.nearest);
}

async function loadModel() {
  const response = await fetch("/model-data.json", { cache: "no-store" });
  if (!response.ok) throw new Error("Historical IPL model data is missing");
  model = await response.json();
}

async function refreshLiveScore() {
  if (refreshInFlight) return;
  refreshInFlight = true;
  els.liveState.textContent = "Refreshing";
  els.liveState.classList.remove("error");
  try {
    const response = await fetch("/api/live-score", { cache: "no-store" });
    const payload = await response.json();
    if (!response.ok || !payload.ok) {
      throw new Error(payload.details?.length ? payload.details.join(" · ") : payload.error);
    }

    live = payload.score;
    if (adjustedFirstTotal === null) adjustedFirstTotal = live.innings.first.runs;
    setReady();
    els.liveState.textContent = live.status;
    renderPrediction();
  } catch (error) {
    live = null;
    setBlocked("The live score feed is unavailable, so the predictor is locked.", [
      error.message,
    ]);
  } finally {
    refreshInFlight = false;
    nextRefreshAt = Date.now() + refreshEveryMs;
  }
}

function setFirstTotal(value) {
  adjustedFirstTotal = clamp(Math.round(Number(value) || live?.innings.first.runs || 0), 80, 340);
  renderPrediction();
}

els.refreshButton.addEventListener("click", refreshLiveScore);
els.totalDown.addEventListener("click", () => setFirstTotal(Number(els.firstTotal.value) - 1));
els.totalUp.addEventListener("click", () => setFirstTotal(Number(els.firstTotal.value) + 1));
els.firstTotal.addEventListener("input", (event) => setFirstTotal(event.target.value));
els.totalSlider.addEventListener("input", (event) => setFirstTotal(event.target.value));

function refreshTick() {
  if (!nextRefreshAt) return;
  const seconds = Math.max(0, Math.ceil((nextRefreshAt - Date.now()) / 1000));
  els.autoRefreshLine.textContent = refreshInFlight
    ? "Refreshing live score now"
    : `Auto refresh in ${seconds}s`;
  if (seconds === 0 && !refreshInFlight) refreshLiveScore();
}

try {
  await loadModel();
  await refreshLiveScore();
  window.setInterval(refreshTick, 1000);
} catch (error) {
  setBlocked("The historical IPL model could not load.", [error.message]);
}

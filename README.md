# IPL Win Predictor

Live SRH vs RCB win predictor for IPL 2026 Match 67.

The app runs a local Node server that:

- fetches the current live score from public live score pages,
- refuses to run the predictor if a live score cannot be fetched,
- uses Cricsheet IPL ball-by-ball history to estimate chase probability,
- lets you adjust the first-innings total after the innings is complete and instantly recalculates the win probability.

## Run

```bash
npm start
```

Open [http://localhost:4173](http://localhost:4173).

## Model Data

On first start, the app downloads the Cricsheet Indian Premier League JSON archive and builds `public/model-data.json`. To rebuild it later after downloading and extracting `ipl_json.zip` into `ipl_json/`, run:

```bash
npm run build:model
```

## Notes

This is a live-score-backed predictor. If the server cannot fetch the current match score, the UI locks instead of showing stale or manual-only predictions.

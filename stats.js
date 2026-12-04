const leaderboardsContainer = document.getElementById('leaderboards');
const statusContainer = document.getElementById('stats-status');
const API_BASE_URL = window.STRAVA_API_BASE_URL?.replace(/\/+$/, '');
const METERS_TO_MILES = 0.000621371;
const DECEMBER_START = '2026-12-01';
const DECEMBER_END = '2027-01-01';
const TEAMS = [
  {
    name: 'Not Your Average Toes',
    members: ['Eric Kwiatkowski', 'Zach Whitehead']
  },
  {
    name: 'Ministered Miles',
    members: ['Luke Calvert', 'Mitch Green']
  }
];

function isBackendConfigured() {
  if (!API_BASE_URL || API_BASE_URL.includes('YOUR_RENDER_SERVICE')) {
    return false;
  }

  try {
    const url = new URL(API_BASE_URL);
    return url.protocol === 'https:' || url.hostname === 'localhost';
  } catch {
    return false;
  }
}

function setStatus(message, isError = false) {
  statusContainer.textContent = message;
  statusContainer.className = isError ? 'error' : 'status';
  statusContainer.hidden = message.length === 0;
}

function isDecember2026Run(activity) {
  if (activity.type !== 'Run' || typeof activity.start_date_local !== 'string') {
    return false;
  }
  const date = activity.start_date_local.slice(0, 10);
  return date >= DECEMBER_START && date < DECEMBER_END;
}

function createRunnerStats() {
  return TEAMS.flatMap(team => team.members.map(name => ({
    name,
    team: team.name,
    totalMeters: 0,
    runCount: 0,
    longestRun: null,
    fastestPace: null,
    lowestAverageHeartRate: null
  })));
}

function buildRunnerStats(activities) {
  const runners = createRunnerStats();
  const runnersByName = new Map(
    runners.map(runner => [runner.name.toLowerCase(), runner])
  );

  activities.forEach(activity => {
    const runner = runnersByName.get(activity.athleteName?.toLowerCase());
    if (!runner || !Number.isFinite(activity.distance) || activity.distance < 0) {
      return;
    }

    runner.totalMeters += activity.distance;
    runner.runCount += 1;
    runner.longestRun = runner.longestRun === null || activity.distance > runner.longestRun.distance
      ? {
          distance: activity.distance,
          date: activity.start_date_local
        }
      : runner.longestRun;

    if (Number.isFinite(activity.paceSecondsPerMile) && activity.paceSecondsPerMile > 0) {
      runner.fastestPace = runner.fastestPace === null ||
        activity.paceSecondsPerMile < runner.fastestPace.paceSecondsPerMile
        ? {
            paceSecondsPerMile: activity.paceSecondsPerMile,
            date: activity.start_date_local
          }
        : runner.fastestPace;
    }

    if (Number.isFinite(activity.averageHeartrate) && activity.averageHeartrate > 0) {
      if (
        runner.lowestAverageHeartRate === null ||
        activity.averageHeartrate < runner.lowestAverageHeartRate.value
      ) {
        runner.lowestAverageHeartRate = {
          value: activity.averageHeartrate,
          date: activity.start_date_local
        };
      }
    }
  });

  return runners.map(runner => ({
    ...runner,
    totalMiles: runner.totalMeters * METERS_TO_MILES
  }));
}

function formatPace(secondsPerMile) {
  const totalSeconds = Math.round(secondsPerMile);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds} /mi`;
}

function formatDate(startDateLocal) {
  const [year, month, day] = startDateLocal.slice(0, 10).split('-');
  return `${month}/${day}/${year}`;
}

function rankRunners(runners, getValue, direction = 'desc') {
  const multiplier = direction === 'asc' ? 1 : -1;
  return runners
    .filter(runner => Number.isFinite(getValue(runner)))
    .sort((first, second) =>
      multiplier * (getValue(first) - getValue(second)) ||
      first.name.localeCompare(second.name)
    )
    .slice(0, 5);
}

function renderLeaderboard({ title, runners, getValue, direction, formatResult }) {
  const section = document.createElement('section');
  section.className = 'leaderboard-card';

  const heading = document.createElement('h2');
  heading.textContent = title;
  section.appendChild(heading);

  const rankedRunners = rankRunners(runners, getValue, direction);
  if (rankedRunners.length === 0) {
    const emptyMessage = document.createElement('p');
    emptyMessage.textContent = 'No qualifying runs yet.';
    section.appendChild(emptyMessage);
    return section;
  }

  const list = document.createElement('ol');
  list.className = 'leaderboard-list';
  rankedRunners.forEach((runner, index) => {
    const item = document.createElement('li');
    item.className = 'leaderboard-entry';

    const rank = document.createElement('span');
    rank.className = 'leaderboard-rank';
    rank.setAttribute('aria-label', `Rank ${index + 1}`);
    rank.textContent = String(index + 1);
    item.appendChild(rank);

    const runnerInfo = document.createElement('span');
    runnerInfo.className = 'leaderboard-runner';
    const runnerName = document.createElement('strong');
    runnerName.textContent = runner.name;
    if (index === 0) {
      const trophy = document.createElement('span');
      trophy.className = 'leaderboard-trophy';
      trophy.setAttribute('role', 'img');
      trophy.setAttribute('aria-label', 'First place');
      trophy.textContent = '🏆';
      runnerName.append(' ', trophy);
    }
    const teamName = document.createElement('small');
    teamName.textContent = runner.team;
    runnerInfo.append(runnerName, teamName);
    item.appendChild(runnerInfo);

    const result = document.createElement('span');
    result.className = 'leaderboard-result';
    const value = document.createElement('strong');
    value.textContent = formatResult(runner);
    result.appendChild(value);
    item.appendChild(result);

    list.appendChild(item);
  });
  section.appendChild(list);
  return section;
}

function renderLeaderboards(runners) {
  const longestRun = runner => runner.longestRun?.distance ?? null;
  const fastestPace = runner => runner.fastestPace?.paceSecondsPerMile ?? null;

  const definitions = [
    {
      title: 'Total Miles',
      getValue: runner => runner.totalMiles,
      formatResult: runner => `${runner.totalMiles.toFixed(2)} mi`
    },
    {
      title: 'Total Runs',
      getValue: runner => runner.runCount,
      formatResult: runner => String(runner.runCount)
    },
    {
      title: 'Longest Run',
      getValue: longestRun,
      formatResult: runner =>
        `${(runner.longestRun.distance * METERS_TO_MILES).toFixed(2)} mi · ${formatDate(runner.longestRun.date)}`
    },
    {
      title: 'Fastest Pace',
      direction: 'asc',
      getValue: fastestPace,
      formatResult: runner =>
        `${formatPace(runner.fastestPace.paceSecondsPerMile)} · ${formatDate(runner.fastestPace.date)}`
    },
    {
      title: 'Lowest Avg HR',
      direction: 'asc',
      getValue: runner => runner.lowestAverageHeartRate?.value ?? null,
      formatResult: runner =>
        `${Math.round(runner.lowestAverageHeartRate.value)} bpm · ${formatDate(runner.lowestAverageHeartRate.date)}`
    }
  ];

  leaderboardsContainer.replaceChildren(
    ...definitions.map(definition => renderLeaderboard({
      ...definition,
      runners
    }))
  );
}

async function loadStats() {
  if (!isBackendConfigured()) {
    setStatus('Configure the Render service URL in strava_config.js to load statistics.', true);
    return;
  }

  try {
    const response = await fetch(`${API_BASE_URL}/api/activities`);
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || `Backend returned HTTP ${response.status}.`);
    }
    if (!Array.isArray(result.activities)) {
      throw new Error('The backend returned an unexpected activities response.');
    }

    const decemberRuns = result.activities.filter(isDecember2026Run);
    renderLeaderboards(buildRunnerStats(decemberRuns));
    setStatus('');
  } catch (error) {
    console.error('Error loading running statistics:', error);
    setStatus(`Failed to load statistics: ${error.message}`, true);
  }
}

loadStats();

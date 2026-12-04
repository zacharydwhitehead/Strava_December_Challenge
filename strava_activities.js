const activitiesContainer = document.getElementById('activities-container');
const teamTotalMilesContainer = document.getElementById('team-total-miles');
const runnerConnectionsContainer = document.getElementById('runner-connections');
const statusContainer = document.getElementById('activities-status');
const API_BASE_URL = window.STRAVA_API_BASE_URL?.replace(/\/+$/, '');
const METERS_TO_MILES = 0.000621371;
const DECEMBER_START = '2026-12-01';
const DECEMBER_END = '2027-01-01';
const TEAMS = [
  {
    name: 'Not Your Average Toes',
    members: ['Eric Kwiatkowski', 'Zach Whitehead'],
    logo: 'not-your-average-toes-logo.jpg'
  },
  {
    name: 'Ministered Miles',
    members: ['Luke Calvert', 'Mitch Green'],
    logo: 'ministered-miles-logo.jpg'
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
  if (statusContainer) {
    statusContainer.textContent = message;
    statusContainer.className = isError ? 'error' : 'status';
  }
}

function renderRunnerConnections(connectedRunners) {
  if (!runnerConnectionsContainer) {
    return;
  }

  runnerConnectionsContainer.replaceChildren();
  const heading = document.createElement('h2');
  heading.className = 'strava-connections-heading';
  const logo = document.createElement('img');
  logo.className = 'strava-connections-logo';
  logo.src = 'strava-logo-nav.png';
  logo.alt = '';
  heading.append(logo, document.createTextNode('Connections'));
  runnerConnectionsContainer.appendChild(heading);

  if (!isBackendConfigured()) {
    const configMessage = document.createElement('p');
    configMessage.textContent = 'Set the Render service URL in strava_config.js to enable connections.';
    runnerConnectionsContainer.appendChild(configMessage);
    return;
  }

  const connected = connectedRunners === null
    ? null
    : new Set(connectedRunners.map(name => name.toLowerCase()));

  const list = document.createElement('ul');
  TEAMS.flatMap(team => team.members).forEach(member => {
    const item = document.createElement('li');
    item.append(document.createTextNode(`${member}: `));

    if (connected === null) {
      item.append('Checking...');
    } else if (connected.has(member.toLowerCase())) {
      item.append('Connected');
    } else {
      const link = document.createElement('a');
      const authUrl = new URL('/auth/start', API_BASE_URL);
      authUrl.searchParams.set('runner', member);
      link.href = authUrl.toString();
      link.textContent = 'Connect';
      item.appendChild(link);
    }

    list.appendChild(item);
  });
  runnerConnectionsContainer.appendChild(list);
}

function calculateDailyTeamTotals(activities) {
  const today = new Date();
  const lastDay = today.getFullYear() === 2026 && today.getMonth() === 11
    ? today.getDate()
    : 31;
  const totalsByTeamAndDay = new Map(
    TEAMS.map(team => [team.name, new Map()])
  );

  for (let day = 1; day <= lastDay; day += 1) {
    const date = `2026-12-${String(day).padStart(2, '0')}`;
    TEAMS.forEach(team => totalsByTeamAndDay.get(team.name).set(date, 0));
  }

  activities.forEach(activity => {
    const date = activity.start_date_local.slice(0, 10);
    if (date > `2026-12-${String(lastDay).padStart(2, '0')}`) {
      return;
    }

    const teamTotals = totalsByTeamAndDay.get(activity.teamName);
    if (teamTotals?.has(date)) {
      teamTotals.set(date, teamTotals.get(date) + activity.distance * METERS_TO_MILES);
    }
  });

  const weeklyPeriods = [];
  for (let day = 1; day <= lastDay;) {
    const weekday = new Date(Date.UTC(2026, 11, day)).getUTCDay();
    const weekStartDay = Math.max(1, day - ((weekday + 6) % 7));
    const weekEndDay = Math.min(31, day + ((7 - weekday) % 7));
    weeklyPeriods.push({
      key: `${weekStartDay}-${weekEndDay}`,
      label: `Dec ${weekStartDay}-${weekEndDay}`,
      startDay: weekStartDay,
      endDay: weekEndDay
    });
    day = weekEndDay + 1;
  }

  const totalsByTeamAndWeek = new Map(
    TEAMS.map(team => {
      const dailyTotals = totalsByTeamAndDay.get(team.name);
      const weeklyTotals = new Map(weeklyPeriods.map(period => {
        let total = 0;
        const lastAvailableDay = Math.min(period.endDay, lastDay);
        for (let day = period.startDay; day <= lastAvailableDay; day += 1) {
          const date = `2026-12-${String(day).padStart(2, '0')}`;
          total += dailyTotals.get(date);
        }
        return [period.key, total];
      }));
      return [team.name, weeklyTotals];
    })
  );

  return { lastDay, totalsByTeamAndDay, weeklyPeriods, totalsByTeamAndWeek };
}

function renderTeamTotalMiles({ totalsByTeamAndDay, weeklyPeriods, totalsByTeamAndWeek }) {
  const teamTotals = TEAMS.map(team => {
    const dailyTotals = totalsByTeamAndDay.get(team.name);
    const weeklyTotals = totalsByTeamAndWeek.get(team.name);
    const totalMiles = Array.from(dailyTotals.values())
      .reduce((total, miles) => total + miles, 0);
    return { team, dailyTotals, weeklyTotals, totalMiles };
  });
  const highestDisplayedTotal = Math.max(
    ...teamTotals.map(({ totalMiles }) => Number(totalMiles.toFixed(2)))
  );
  const leaders = teamTotals.filter(({ totalMiles }) =>
    Number(totalMiles.toFixed(2)) === highestDisplayedTotal
  );
  const leaderName = leaders.length === 1 ? leaders[0].team.name : null;

  teamTotalMilesContainer.innerHTML = `
    <div class="team-total-grid">
      ${teamTotals.map(({ team, dailyTotals, weeklyTotals, totalMiles }) => `
          <article class="team-mileage-table-card">
            ${team.logo
              ? `
                <a class="team-logo-wrap" href="teams.html" aria-label="View ${team.name} on the Teams page">
                  <img class="team-logo" src="${team.logo}" alt="">
                  ${team.name === leaderName
                    ? '<span class="team-leader-badge" role="img" aria-label="December mileage leader">🔥</span>'
                    : ''}
                </a>
              `
              : ''}
            <h3>${team.name}</h3>
            <p class="team-total-label">December total</p>
            <p class="team-total-distance"><strong>${totalMiles.toFixed(2)} mi</strong></p>
            <div class="daily-totals-table-scroll">
              <table class="daily-totals-table team-daily-totals-table">
                <thead>
                  <tr><th scope="col">Day</th><th scope="col">Miles</th></tr>
                </thead>
                <tbody>
                  ${Array.from(dailyTotals)
                    .sort(([firstDate], [secondDate]) => secondDate.localeCompare(firstDate))
                    .map(([date, miles]) => {
                      const formattedDate = new Date(`${date}T00:00:00`).toLocaleDateString(undefined, {
                        month: 'short',
                        day: 'numeric'
                      });
                      return `
                    <tr>
                      <th scope="row">${formattedDate}</th>
                      <td><a class="daily-mileage-link" href="strava_activity_details.html?date=${date}" aria-label="View runs on ${formattedDate} (${miles.toFixed(2)} miles for ${team.name})">${miles.toFixed(2)} mi</a></td>
                    </tr>
                  `;
                    }).join('')}
                </tbody>
              </table>
            </div>
            <h4 class="weekly-totals-heading">Weekly totals</h4>
            <div class="daily-totals-table-scroll">
              <table class="daily-totals-table team-weekly-totals-table">
                <thead>
                  <tr><th scope="col">Week</th><th scope="col">Miles</th></tr>
                </thead>
                <tbody>
                  ${weeklyPeriods.slice().reverse().map(period => `
                    <tr>
                      <th scope="row">${period.label}</th>
                      <td>${weeklyTotals.get(period.key).toFixed(2)} mi</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </article>
      `).join('')}
    </div>
  `;
}

function appendTableCell(row, value, label, isRowHeading = false) {
  const cell = document.createElement(isRowHeading ? 'th' : 'td');
  cell.dataset.label = label;
  if (isRowHeading) {
    cell.scope = 'row';
  }
  cell.textContent = value;
  row.appendChild(cell);
}

function formatPace(secondsPerMile) {
  if (!Number.isFinite(secondsPerMile) || secondsPerMile <= 0) {
    return 'Unavailable';
  }

  const totalSeconds = Math.round(secondsPerMile);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds} /mi`;
}

function formatActivityDate(startDateLocal) {
  const [year, month, day] = startDateLocal.slice(0, 10).split('-');
  return `${month}/${day}/${year}`;
}

function isValidDecemberDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return false;
  }
  const parsedDate = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsedDate.getTime()) &&
    parsedDate.toISOString().slice(0, 10) === date &&
    date >= DECEMBER_START &&
    date < DECEMBER_END;
}

function renderDetailedActivities(activities, selectedDate = null) {
  if (!activitiesContainer) {
    return;
  }

  activitiesContainer.replaceChildren();
  const heading = document.createElement('h2');
  heading.textContent = selectedDate
    ? `Run History — ${formatActivityDate(selectedDate)}`
    : 'Run History';
  activitiesContainer.appendChild(heading);

  const teamGrid = document.createElement('div');
  teamGrid.className = 'team-total-grid';
  TEAMS.forEach(team => {
    const teamActivities = activities.filter(activity => activity.teamName === team.name);
    const panel = document.createElement('article');
    panel.className = 'team-mileage-table-card';

    const teamHeading = document.createElement('h3');
    teamHeading.textContent = team.name;
    panel.appendChild(teamHeading);

    const scrollContainer = document.createElement('div');
    scrollContainer.className = 'daily-totals-table-scroll';
    const table = document.createElement('table');
    table.className = 'daily-totals-table activity-details-table';

    const tableHead = document.createElement('thead');
    const headerRow = document.createElement('tr');
    ['Runner', 'Date', 'Distance', 'Time', 'Pace', 'Avg HR', 'Run'].forEach(label => {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = label;
      headerRow.appendChild(cell);
    });
    tableHead.appendChild(headerRow);
    table.appendChild(tableHead);

    const tableBody = document.createElement('tbody');
    if (teamActivities.length === 0) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 7;
      cell.className = 'activity-empty-cell';
      cell.textContent = 'No runs found.';
      row.appendChild(cell);
      tableBody.appendChild(row);
    } else {
      teamActivities.forEach(activity => {
        const row = document.createElement('tr');
        appendTableCell(row, activity.athleteName, 'Runner');
        appendTableCell(row, formatActivityDate(activity.start_date_local), 'Date', true);
        appendTableCell(row, `${(activity.distance * METERS_TO_MILES).toFixed(2)} mi`, 'Distance');
        appendTableCell(row, `${Math.round(activity.moving_time / 60)} min`, 'Time');
        appendTableCell(row, formatPace(activity.paceSecondsPerMile), 'Pace');
        appendTableCell(row, Number.isFinite(activity.averageHeartrate)
          ? `${Math.round(activity.averageHeartrate)} bpm`
          : 'Unavailable', 'Avg HR');
        appendTableCell(row, activity.name, 'Run');
        tableBody.appendChild(row);
      });
    }
    table.appendChild(tableBody);
    scrollContainer.appendChild(table);
    panel.appendChild(scrollContainer);
    teamGrid.appendChild(panel);
  });
  activitiesContainer.appendChild(teamGrid);
}

function showAuthResult() {
  const result = new URLSearchParams(window.location.search).get('auth');
  if (result === 'connected') {
    setStatus('Strava account connected successfully.');
  } else if (result === 'denied') {
    setStatus('Strava authorization was cancelled. No account was connected.', true);
  }
}

async function getStravaActivities() {
  renderRunnerConnections(null);
  showAuthResult();

  let selectedDate = null;
  if (activitiesContainer) {
    const query = new URLSearchParams(window.location.search);
    if (query.has('date')) {
      selectedDate = query.get('date');
      if (!selectedDate || !isValidDecemberDate(selectedDate)) {
        activitiesContainer.textContent = 'Choose a valid date in December 2026.';
        return;
      }
    }
  }

  if (!isBackendConfigured()) {
    setStatus('Configure the Render service URL in strava_config.js before loading activities.', true);
    if (teamTotalMilesContainer) {
      teamTotalMilesContainer.textContent = '';
    }
    if (activitiesContainer) {
      activitiesContainer.textContent = 'Activities are unavailable until the backend URL is configured.';
    }
    return;
  }

  try {
    const response = await fetch(`${API_BASE_URL}/api/activities`);
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || `Backend returned HTTP ${response.status}.`);
    }
    if (!Array.isArray(result.activities) || !Array.isArray(result.connectedRunners)) {
      throw new Error('The backend returned an unexpected activities response.');
    }

    const decemberRuns = result.activities.filter(activity =>
      activity.type === 'Run' &&
      activity.start_date_local?.slice(0, 10) >= DECEMBER_START &&
      activity.start_date_local?.slice(0, 10) < DECEMBER_END
    );
    const displayedRuns = selectedDate
      ? decemberRuns.filter(activity => activity.start_date_local.slice(0, 10) === selectedDate)
      : decemberRuns;

    if (teamTotalMilesContainer) {
      renderTeamTotalMiles(calculateDailyTeamTotals(decemberRuns));
    }
    renderDetailedActivities(displayedRuns, selectedDate);
    renderRunnerConnections(result.connectedRunners);

    if (result.connectedRunners.length < 4) {
      setStatus(`${result.connectedRunners.length} of 4 runners have connected their Strava accounts.`);
    }
  } catch (error) {
    console.error('Error fetching Strava data:', error);
    setStatus(`Failed to load activities: ${error.message}`, true);
    if (teamTotalMilesContainer) {
      teamTotalMilesContainer.textContent = '';
    }
    if (activitiesContainer) {
      activitiesContainer.textContent = 'Failed to load activities.';
    }
    renderRunnerConnections(null);
  }
}

getStravaActivities();

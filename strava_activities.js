const activitiesContainer = document.getElementById('activities-container');
const dailyTotalsContainer = document.getElementById('daily-totals');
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
  heading.textContent = 'Connect team members';
  runnerConnectionsContainer.appendChild(heading);

  const note = document.createElement('p');
  note.textContent = 'Each runner must connect their own Strava account.';
  runnerConnectionsContainer.appendChild(note);

  if (!isBackendConfigured()) {
    const configMessage = document.createElement('p');
    configMessage.textContent = 'Set the Render service URL in strava_config.js to enable connections.';
    runnerConnectionsContainer.appendChild(configMessage);
    return;
  }

  const connected = connectedRunners === null
    ? null
    : new Set(connectedRunners.map(name => name.toLowerCase()));

  TEAMS.forEach(team => {
    const teamSection = document.createElement('section');
    const teamHeading = document.createElement('h3');
    teamHeading.textContent = team.name;
    teamSection.appendChild(teamHeading);

    const list = document.createElement('ul');
    team.members.forEach(member => {
      const item = document.createElement('li');
      const status = document.createElement('span');
      status.textContent = connected === null
        ? 'Status checking'
        : connected.has(member.toLowerCase())
          ? 'Connected'
          : 'Not connected';
      item.appendChild(status);
      item.append(' ');

      const link = document.createElement('a');
      const authUrl = new URL('/auth/start', API_BASE_URL);
      authUrl.searchParams.set('runner', member);
      link.href = authUrl.toString();
      link.textContent = connected?.has(member.toLowerCase())
        ? `Reconnect ${member}`
        : `Connect ${member}`;
      item.appendChild(link);
      list.appendChild(item);
    });

    teamSection.appendChild(list);
    runnerConnectionsContainer.appendChild(teamSection);
  });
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

  return { lastDay, totalsByTeamAndDay };
}

function renderDailyTotals({ totalsByTeamAndDay }) {
  dailyTotalsContainer.innerHTML = `
    <h2>Daily miles by team in December 2026</h2>
    <div class="daily-totals-table-scroll">
      <table class="daily-totals-table">
        <thead>
          <tr>
            <th scope="col">Date</th>
            ${TEAMS.map(team => `<th scope="col">${team.name}</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          ${Array.from(totalsByTeamAndDay.values().next().value.keys(), date => `
            <tr>
              <th scope="row">${new Date(`${date}T00:00:00`).toLocaleDateString(undefined, {
                month: 'short',
                day: 'numeric'
              })}</th>
              ${TEAMS.map(team =>
                `<td>${totalsByTeamAndDay.get(team.name).get(date).toFixed(2)} mi</td>`
              ).join('')}
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderTeamTotalMiles({ totalsByTeamAndDay }) {
  const teamTotals = TEAMS.map(team => {
    const dailyTotals = totalsByTeamAndDay.get(team.name);
    const totalMiles = Array.from(dailyTotals.values())
      .reduce((total, miles) => total + miles, 0);
    return { team, dailyTotals, totalMiles };
  });
  const highestDisplayedTotal = Math.max(
    ...teamTotals.map(({ totalMiles }) => Number(totalMiles.toFixed(2)))
  );
  const leaders = teamTotals.filter(({ totalMiles }) =>
    Number(totalMiles.toFixed(2)) === highestDisplayedTotal
  );
  const leaderName = leaders.length === 1 ? leaders[0].team.name : null;

  teamTotalMilesContainer.innerHTML = `
    <h2>December 2026 miles by team</h2>
    <div class="team-total-grid">
      ${teamTotals.map(({ team, dailyTotals, totalMiles }) => `
          <article class="team-mileage-table-card">
            ${team.logo
              ? `
                <div class="team-logo-wrap">
                  <img class="team-logo" src="${team.logo}" alt="${team.name} logo">
                  ${team.name === leaderName
                    ? '<span class="team-leader-badge" role="img" aria-label="December mileage leader">🔥</span>'
                    : ''}
                </div>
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
                  ${Array.from(dailyTotals, ([date, miles]) => `
                    <tr>
                      <th scope="row">${new Date(`${date}T00:00:00`).toLocaleDateString(undefined, {
                        month: 'short',
                        day: 'numeric'
                      })}</th>
                      <td>${miles.toFixed(2)} mi</td>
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

function appendTableCell(row, value, isRowHeading = false) {
  const cell = document.createElement(isRowHeading ? 'th' : 'td');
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

function renderDetailedActivities(activities) {
  if (!activitiesContainer) {
    return;
  }

  activitiesContainer.replaceChildren();
  const heading = document.createElement('h2');
  heading.textContent = 'December 2026 runs by team';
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
      cell.textContent = 'No Runs found in December 2026.';
      row.appendChild(cell);
      tableBody.appendChild(row);
    } else {
      teamActivities.forEach(activity => {
        const row = document.createElement('tr');
        appendTableCell(row, activity.athleteName);
        appendTableCell(row, activity.start_date_local.slice(0, 10), true);
        appendTableCell(row, `${(activity.distance * METERS_TO_MILES).toFixed(2)} mi`);
        appendTableCell(row, `${Math.round(activity.moving_time / 60)} min`);
        appendTableCell(row, formatPace(activity.paceSecondsPerMile));
        appendTableCell(row, Number.isFinite(activity.averageHeartrate)
          ? `${Math.round(activity.averageHeartrate)} bpm`
          : 'Unavailable');
        tableBody.appendChild(row);
        appendTableCell(row, activity.name);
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

  if (!isBackendConfigured()) {
    setStatus('Configure the Render service URL in strava_config.js before loading activities.', true);
    if (dailyTotalsContainer) {
      dailyTotalsContainer.textContent = '';
    }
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

    if (dailyTotalsContainer || teamTotalMilesContainer) {
      const dailyTeamTotals = calculateDailyTeamTotals(decemberRuns);
      if (dailyTotalsContainer) {
        renderDailyTotals(dailyTeamTotals);
      }
      if (teamTotalMilesContainer) {
        renderTeamTotalMiles(dailyTeamTotals);
      }
    }
    renderDetailedActivities(decemberRuns);
    renderRunnerConnections(result.connectedRunners);

    if (result.connectedRunners.length < 4) {
      setStatus(`${result.connectedRunners.length} of 4 runners have connected their Strava accounts.`);
    }
  } catch (error) {
    console.error('Error fetching Strava data:', error);
    setStatus(`Failed to load activities: ${error.message}`, true);
    if (dailyTotalsContainer) {
      dailyTotalsContainer.textContent = '';
    }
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

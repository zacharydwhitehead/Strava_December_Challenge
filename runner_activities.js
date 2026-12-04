const activitiesContainer = document.getElementById('runner-activities-container');
const headingContainer = document.getElementById('runner-activities-heading');
const statusContainer = document.getElementById('runner-activities-status');
const API_BASE_URL = window.STRAVA_API_BASE_URL?.replace(/\/+$/, '');
const METERS_TO_MILES = 0.000621371;
const requestedRunner = new URLSearchParams(window.location.search).get('runner');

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

function formatActivityDate(startDateLocal) {
  const [year, month, day] = startDateLocal.slice(0, 10).split('-');
  return `${month}/${day}/${year}`;
}

function formatDuration(seconds) {
  const totalMinutes = Math.round(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) {
    return `${minutes} min`;
  }
  return minutes === 0 ? `${hours} hr` : `${hours} hr ${minutes} min`;
}

function appendActivityCell(row, value, label, isRowHeading = false) {
  const cell = document.createElement(isRowHeading ? 'th' : 'td');
  cell.dataset.label = label;
  if (isRowHeading) {
    cell.scope = 'row';
  }
  cell.textContent = value;
  row.appendChild(cell);
}

function renderActivities(activities) {
  activitiesContainer.replaceChildren();

  const scrollContainer = document.createElement('div');
  scrollContainer.className = 'daily-totals-table-scroll';
  const table = document.createElement('table');
  table.className = 'daily-totals-table activity-details-table';

  const tableHead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  ['Date', 'Activity', 'Type', 'Distance', 'Time', 'Avg HR'].forEach(label => {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = label;
    headerRow.appendChild(cell);
  });
  tableHead.appendChild(headerRow);
  table.appendChild(tableHead);

  const tableBody = document.createElement('tbody');
  if (activities.length === 0) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 6;
    cell.className = 'activity-empty-cell';
    cell.textContent = 'No public activities found.';
    row.appendChild(cell);
    tableBody.appendChild(row);
  } else {
    activities.forEach(activity => {
      const row = document.createElement('tr');
      appendActivityCell(row, formatActivityDate(activity.start_date_local), 'Date', true);
      appendActivityCell(row, activity.name, 'Activity');
      appendActivityCell(row, activity.type, 'Type');
      appendActivityCell(row, `${(activity.distance * METERS_TO_MILES).toFixed(2)} mi`, 'Distance');
      appendActivityCell(row, formatDuration(activity.moving_time), 'Time');
      appendActivityCell(row, Number.isFinite(activity.averageHeartrate)
        ? `${Math.round(activity.averageHeartrate)} bpm`
        : 'Unavailable', 'Avg HR');
      tableBody.appendChild(row);
    });
  }
  table.appendChild(tableBody);
  scrollContainer.appendChild(table);
  activitiesContainer.appendChild(scrollContainer);
}

function renderNotConnected() {
  activitiesContainer.replaceChildren();
  const message = document.createElement('p');
  message.append('This runner has not connected a Strava account. ');

  const connectLink = document.createElement('a');
  const authUrl = new URL('/auth/start', API_BASE_URL);
  authUrl.searchParams.set('runner', requestedRunner);
  connectLink.href = authUrl.toString();
  connectLink.textContent = `Connect ${requestedRunner}'s account`;
  message.appendChild(connectLink);
  activitiesContainer.appendChild(message);
  setStatus('');
}

async function loadRunnerActivities() {
  if (!requestedRunner) {
    setStatus('Select a runner from the Teams page.', true);
    return;
  }
  if (!isBackendConfigured()) {
    setStatus('Configure the Render service URL in strava_config.js to load activities.', true);
    return;
  }

  headingContainer.textContent = `${requestedRunner}'s Last 20 Activities`;
  document.title = `${requestedRunner}'s Recent Activities`;

  try {
    const url = new URL('/api/runner-activities', API_BASE_URL);
    url.searchParams.set('runner', requestedRunner);
    const response = await fetch(url);
    const result = await response.json();

    if (response.status === 404) {
      renderNotConnected();
      return;
    }
    if (!response.ok) {
      throw new Error(result.error || `Backend returned HTTP ${response.status}.`);
    }
    if (
      result.runner?.name !== requestedRunner ||
      !Array.isArray(result.activities) ||
      result.activities.some(activity =>
        typeof activity.name !== 'string' ||
        typeof activity.type !== 'string' ||
        typeof activity.start_date_local !== 'string' ||
        !Number.isFinite(activity.distance) ||
        !Number.isFinite(activity.moving_time)
      )
    ) {
      throw new Error('The backend returned an unexpected activities response.');
    }

    renderActivities(result.activities);
    setStatus('');
  } catch (error) {
    console.error('Error fetching runner activities:', error);
    setStatus(`Failed to load activities: ${error.message}`, true);
  }
}

loadRunnerActivities();

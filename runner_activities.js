const activitiesContainer = document.getElementById('runner-activities-container');
const statusContainer = document.getElementById('runner-activities-status');
const profileName = document.getElementById('runner-profile-name');
const profileImage = document.getElementById('runner-profile-image');
const profileUsername = document.getElementById('runner-profile-username');
const profileTeamLogoLink = document.getElementById('runner-profile-team-logo-link');
const profileTeamLogo = document.getElementById('runner-profile-team-logo');
const profileLink = document.getElementById('runner-profile-link');
const API_BASE_URL = window.STRAVA_API_BASE_URL?.replace(/\/+$/, '');
const METERS_TO_MILES = 0.000621371;
const requestedRunner = new URLSearchParams(window.location.search).get('runner');
const TEAM_LOGOS = {
  'Not Your Average Toes': 'not-your-average-toes-logo.jpg',
  'Ministered Miles': 'ministered-miles-logo.jpg'
};

profileName.textContent = requestedRunner || 'Runner Profile';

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

function setProfileDetail(element, value, prefix = '') {
  const hasValue = typeof value === 'string' && value.trim().length > 0;
  element.textContent = hasValue ? `${prefix}${value}` : '';
  element.hidden = !hasValue;
}

function isOptionalString(value) {
  return value === null || typeof value === 'string';
}

function renderRunnerProfile(runner) {
  profileName.textContent = runner.name;
  if (typeof runner.profilePhoto === 'string' && runner.profilePhoto.length > 0) {
    profileImage.src = runner.profilePhoto;
    profileImage.alt = `${runner.name}'s Strava profile photo`;
    profileImage.hidden = false;
    profileImage.addEventListener('error', () => {
      profileImage.hidden = true;
    }, { once: true });
  } else {
    profileImage.removeAttribute('src');
    profileImage.hidden = true;
  }

  setProfileDetail(profileUsername, runner.username, '@');
  const teamLogo = TEAM_LOGOS[runner.team];
  if (teamLogo) {
    profileTeamLogo.src = teamLogo;
    profileTeamLogo.alt = `${runner.team} logo`;
    profileTeamLogoLink.setAttribute('aria-label', `View ${runner.team} on the Teams page`);
    profileTeamLogoLink.hidden = false;
  } else {
    profileTeamLogo.removeAttribute('src');
    profileTeamLogo.alt = '';
    profileTeamLogoLink.removeAttribute('aria-label');
    profileTeamLogoLink.hidden = true;
  }
  if (typeof runner.profileUrl === 'string' && runner.profileUrl.length > 0) {
    profileLink.href = runner.profileUrl;
    profileLink.hidden = false;
  } else {
    profileLink.removeAttribute('href');
    profileLink.hidden = true;
  }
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
  ['Date', 'Activity', 'Distance', 'Time', 'Avg HR'].forEach(label => {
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
    cell.colSpan = 5;
    cell.className = 'activity-empty-cell';
    cell.textContent = 'No activities found.';
    row.appendChild(cell);
    tableBody.appendChild(row);
  } else {
    activities.forEach(activity => {
      const row = document.createElement('tr');
      appendActivityCell(row, formatActivityDate(activity.start_date_local), 'Date', true);
      appendActivityCell(row, activity.name, 'Activity');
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
      typeof result.runner.team !== 'string' ||
      typeof result.runner.profileUrl !== 'string' ||
      !isOptionalString(result.runner.username) ||
      !isOptionalString(result.runner.profilePhoto) ||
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

    renderRunnerProfile(result.runner);
    renderActivities(result.activities);
    setStatus('');
  } catch (error) {
    console.error('Error fetching runner activities:', error);
    setStatus(`Failed to load activities: ${error.message}`, true);
  }
}

loadRunnerActivities();

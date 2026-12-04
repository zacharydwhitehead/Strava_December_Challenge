const teamsContainer = document.getElementById('teams-container');
const statusContainer = document.getElementById('teams-status');
const API_BASE_URL = window.STRAVA_API_BASE_URL?.replace(/\/+$/, '');
const TEAM_LOGOS = {
  'Not Your Average Toes': 'not-your-average-toes-logo.jpg',
  'Ministered Miles': 'ministered-miles-logo.jpg'
};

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

function createAvatar(runner) {
  const avatar = document.createElement('div');
  avatar.className = 'runner-profile-avatar';

  const placeholder = document.createElement('span');
  placeholder.setAttribute('aria-hidden', 'true');
  placeholder.textContent = runner.name
    .split(/\s+/)
    .map(part => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  avatar.appendChild(placeholder);

  if (runner.profilePhoto) {
    const image = document.createElement('img');
    image.src = runner.profilePhoto;
    image.alt = `${runner.name}'s Strava profile photo`;
    image.addEventListener('error', () => image.replaceWith(placeholder), { once: true });
    avatar.replaceChildren(image);
  }

  return avatar;
}

function renderRunner(runner) {
  const card = document.createElement('article');
  card.className = 'runner-profile-card';

  const activitiesLink = document.createElement('a');
  activitiesLink.className = 'runner-activities-link';
  activitiesLink.href = `runner_activities.html?runner=${encodeURIComponent(runner.name)}`;
  activitiesLink.setAttribute('aria-label', `View ${runner.name}'s last 20 activities`);
  activitiesLink.appendChild(createAvatar(runner));
  const name = document.createElement('h3');
  name.textContent = runner.name;
  activitiesLink.appendChild(name);
  card.appendChild(activitiesLink);

  if (runner.connected) {
    if (runner.username) {
      const username = document.createElement('p');
      username.className = 'runner-profile-username';
      username.textContent = `@${runner.username}`;
      card.appendChild(username);
    }

    const profileLink = document.createElement('a');
    profileLink.href = runner.profileUrl;
    profileLink.target = '_blank';
    profileLink.rel = 'noopener noreferrer';
    profileLink.textContent = 'View Strava profile';
    card.appendChild(profileLink);
  } else {
    const connectionStatus = document.createElement('p');
    connectionStatus.className = 'runner-profile-status';
    connectionStatus.textContent = 'Strava profile not connected';
    card.appendChild(connectionStatus);
  }

  return card;
}

function renderTeams(teams) {
  teamsContainer.replaceChildren();

  teams.forEach(team => {
    const section = document.createElement('section');
    section.className = 'team-profile-section';

    const teamHeading = document.createElement('div');
    teamHeading.className = 'team-profile-heading';
    const logoSource = TEAM_LOGOS[team.name];
    if (logoSource) {
      const logo = document.createElement('img');
      logo.className = 'team-profile-logo';
      logo.src = logoSource;
      logo.alt = `${team.name} logo`;
      teamHeading.appendChild(logo);
    }

    const heading = document.createElement('h2');
    heading.textContent = team.name;
    teamHeading.appendChild(heading);
    section.appendChild(teamHeading);

    const members = document.createElement('div');
    members.className = 'runner-profile-grid';
    team.members.forEach(runner => members.appendChild(renderRunner(runner)));
    section.appendChild(members);

    teamsContainer.appendChild(section);
  });
}

async function loadTeams() {
  if (!isBackendConfigured()) {
    setStatus('Configure the Render service URL in strava_config.js to load team profiles.', true);
    return;
  }

  try {
    const response = await fetch(`${API_BASE_URL}/api/teams`);
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || `Backend returned HTTP ${response.status}.`);
    }
    if (!Array.isArray(result.teams) || result.teams.some(team =>
      typeof team.name !== 'string' || !Array.isArray(team.members)
    )) {
      throw new Error('The backend returned an unexpected team profile response.');
    }

    renderTeams(result.teams);
    setStatus('');
  } catch (error) {
    console.error('Error fetching team profiles:', error);
    setStatus(`Failed to load team profiles: ${error.message}`, true);
  }
}

loadTeams();

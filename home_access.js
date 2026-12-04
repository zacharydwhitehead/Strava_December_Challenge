const ACCESS_CODE = '1225';
const ACCESS_SESSION_KEY = 'decemberChallengeHomeUnlocked';
const accessGate = document.getElementById('home-access-gate');
const accessForm = document.getElementById('home-access-form');
const accessInput = document.getElementById('home-access-code');
const accessError = document.getElementById('home-access-error');
const homeContent = document.getElementById('home-content');

function showAccessError(message, invalidCode = true) {
  accessError.textContent = message;
  accessError.hidden = false;
  if (invalidCode) {
    accessInput.setAttribute('aria-invalid', 'true');
    accessInput.focus();
  } else {
    accessInput.removeAttribute('aria-invalid');
  }
}

function loadScript(source) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = source;
    script.async = false;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Unable to load ${source}.`));
    document.head.appendChild(script);
  });
}

async function openHomepage() {
  accessGate.hidden = true;
  homeContent.hidden = false;

  try {
    await loadScript('strava_config.js');
    await loadScript('strava_activities.js');
  } catch (error) {
    console.error('Unable to initialize the homepage:', error);
    homeContent.hidden = true;
    accessGate.hidden = false;
    showAccessError('The page could not be loaded. Refresh and try again.', false);
  }
}

if (sessionStorage.getItem(ACCESS_SESSION_KEY) === 'true') {
  openHomepage();
} else {
  accessGate.hidden = false;
  accessInput.focus();
}

accessForm.addEventListener('submit', event => {
  event.preventDefault();
  if (!accessForm.reportValidity()) {
    return;
  }

  if (accessInput.value !== ACCESS_CODE) {
    showAccessError('That code is incorrect. Please try again.');
    return;
  }

  accessInput.removeAttribute('aria-invalid');
  accessError.hidden = true;
  sessionStorage.setItem(ACCESS_SESSION_KEY, 'true');
  openHomepage();
});

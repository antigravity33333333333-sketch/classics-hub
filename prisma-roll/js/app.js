import {
  PrismaPeerNetwork,
  getSavedSession,
  clearSession,
} from './network/peerBridge.js';
import {
  showToast,
  setConnectionStatus,
  showView,
  renderLobby,
  renderGame,
} from './ui/renderer.js';

let currentState = null;
let busy = false;

const net = new PrismaPeerNetwork({
  onState: (state) => {
    currentState = state;
    if (state.phase === 'LOBBY') {
      renderLobby(state);
    } else {
      renderGame(state, gameHandlers);
    }
  },
  onConnectionChange: (connected) => {
    setConnectionStatus(connected, currentState !== null);
  },
  onError: (msg) => {
    showToast(msg, true);
  },
});

async function runAction(fn) {
  if (busy) return;
  busy = true;
  try {
    await fn();
  } catch (err) {
    showToast(err.message || 'Aktion fehlgeschlagen.', true);
  } finally {
    busy = false;
  }
}

const gameHandlers = {
  onRoll: () => runAction(() => net.dispatch('game:roll')),
  onWhiteAction: (payload) => runAction(() => net.dispatch('game:whiteAction', payload)),
  onColorAction: (payload) => runAction(() => net.dispatch('game:colorAction', payload)),
};

function init() {
  const logDetails = document.getElementById('log-details');
  if (logDetails && window.matchMedia('(max-width: 720px)').matches) {
    logDetails.open = false;
  }

  const nameInput = document.getElementById('input-player-name');
  const codeInput = document.getElementById('input-room-code');

  document.getElementById('btn-solo-bots').addEventListener('click', () => {
    const name = nameInput.value.trim() || 'Spieler';
    const botCount = Number(document.getElementById('select-bot-count').value) || 2;
    const botType = document.getElementById('select-bot-type')?.value || 'mixed';
    runAction(() => net.createSoloGame(name, botCount, botType));
  });

  document.getElementById('btn-create-room').addEventListener('click', () => {
    const name = nameInput.value.trim();
    if (!name) {
      showToast('Bitte gib zuerst deinen Spielernamen ein.', true);
      nameInput.focus();
      return;
    }
    runAction(() => net.createRoom(name));
  });

  document.getElementById('btn-join-room').addEventListener('click', () => {
    const name = nameInput.value.trim();
    const code = codeInput.value.trim().toUpperCase();
    if (!name) {
      showToast('Bitte gib zuerst deinen Spielernamen ein.', true);
      nameInput.focus();
      return;
    }
    if (!code) {
      showToast('Bitte gib einen Raumcode ein.', true);
      codeInput.focus();
      return;
    }
    runAction(() => net.joinRoom(code, name));
  });

  codeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      document.getElementById('btn-join-room').click();
    }
  });

  document.getElementById('btn-copy-code').addEventListener('click', async () => {
    if (!currentState) return;
    try {
      await navigator.clipboard.writeText(currentState.roomCode);
      showToast(`Raumcode ${currentState.roomCode} kopiert!`);
    } catch {
      showToast(`Raumcode: ${currentState.roomCode}`);
    }
  });

  document.getElementById('btn-toggle-ready').addEventListener('click', () => {
    if (!currentState) return;
    const me = currentState.players.find((p) => p.id === currentState.myPlayerId);
    if (!me) return;
    runAction(() => net.dispatch('lobby:ready', { ready: !me.ready }));
  });

  document.getElementById('btn-add-bot-cautious').addEventListener('click', () => {
    runAction(() => net.dispatch('lobby:addBot', { profileId: 'cautious' }));
  });

  document.getElementById('btn-add-bot-balanced').addEventListener('click', () => {
    runAction(() => net.dispatch('lobby:addBot', { profileId: 'balanced' }));
  });

  document.getElementById('btn-remove-bot').addEventListener('click', () => {
    runAction(() => net.dispatch('lobby:removeBot'));
  });

  document.getElementById('btn-start-game').addEventListener('click', () => {
    runAction(() => net.dispatch('lobby:start'));
  });

  const leaveHandler = () => {
    runAction(async () => {
      try {
        await net.dispatch('room:leave');
      } catch {
        // ignore if already disconnected
      }
      clearSession();
      net.disconnect();
      currentState = null;
      setConnectionStatus(false, false);
      showView('landing');
    });
  };

  document.getElementById('btn-leave-room').addEventListener('click', leaveHandler);
  document.getElementById('btn-gameover-leave').addEventListener('click', leaveHandler);

  document.getElementById('btn-rematch').addEventListener('click', () => {
    runAction(() => net.dispatch('game:rematch'));
  });

  // Auto-reconnect guest if session exists
  const saved = getSavedSession();
  if (saved && saved.roomCode && saved.token) {
    net.reconnectGuest(saved.roomCode, saved.token).catch(() => {
      clearSession();
    });
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

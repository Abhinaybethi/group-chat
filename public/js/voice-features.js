/* Phase 25: Voice Communication */
/* DOM helper */
const $ = (id) => document.getElementById(id);

/* SpeechRecognition controller */
const VoiceRecognition = {
  recognition: null,
  isListening: false,
  interimText: '',
  lang: 'en-US',
  init() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      console.warn('SpeechRecognition not supported in this browser');
      return;
    }
    this.recognition = new SpeechRecognition();
    this.recognition.continuous = true;
    this.recognition.interimResults = true;
    this.recognition.lang = this.lang;
    this.recognition.onstart = () => {
      this.isListening = true;
      const micBtn = $('voice-mic');
      if (micBtn) {
        micBtn.setAttribute('aria-pressed', 'true');
        micBtn.setAttribute('aria-label', 'Stop listening');
      }
    };
    this.recognition.onerror = (event) => {
      this.isListening = false;
      const micBtn = $('voice-mic');
      if (micBtn) {
        micBtn.setAttribute('aria-pressed', 'false');
        micBtn.setAttribute('aria-label', 'Start voice typing');
      }
      showToast('Voice recognition error: ' + (event.error || 'unknown'), 'error');
    };
    this.recognition.onresult = (event) => {
      let finalText = '';
      let interimText = '';
      for (let i = event.resultIndex; i < event.results.length; ++i) {
        const isFinal = event.results[i].isFinal;
        if (isFinal) {
          finalText += event.results[i][0].transcript;
        } else {
          interimText += event.results[i][0].transcript;
        }
      }
      // Update DOM
      const micBtn = $('voice-mic');
      const interimDisplay = $('voice-interim');
      if (interimDisplay) interimDisplay.textContent = interimText;
      // Insert final text into the message textarea (always, not gated by isListening)
      // This ensures transcription persists even after recognition ends
      // and integrates with the existing message submission pipeline.
      if (finalText) {
        // Insert at cursor position or at end of the message textarea, preserving existing text
        const messageInput = $('message');
        const selection = getSelectionText();
        if (selection) {
          // Selection exists: insert transcription after the selected text
          const before = messageInput.value.slice(0, messageInput.selectionStart);
          const after = messageInput.value.slice(messageInput.selectionEnd);
          messageInput.value = before + selection + finalText + after;
        } else if (messageInput.value) {
          // Has existing text: append transcription at end
          messageInput.value = messageInput.value + finalText;
        } else {
          // No existing text: set transcription
          messageInput.value = finalText;
        }
        messageInput.focus();
        messageInput.selectionStart = messageInput.value.length;
        messageInput.selectionEnd = messageInput.value.length;
        // Dispatch input event so chat.js resize() updates Send button state
        messageInput.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };
    this.recognition.onend = () => {
      // Do NOT clear composer value - preserve transcribed text
      this.isListening = false;
      const micBtn = $('voice-mic');
      if (micBtn) {
        micBtn.setAttribute('aria-pressed', 'false');
        micBtn.setAttribute('aria-label', 'Start voice typing');
      }
      // Hide interim display when stopped
      const interimDisplay = $('voice-interim');
      if (interimDisplay) interimDisplay.textContent = '';
    };
  },
  toggle() {
    if (!this.recognition) return;
    if (this.isListening) {
      this.recognition.stop();
    } else {
      try {
        this.recognition.start();
      } catch (e) {
        showToast('Could not start voice recognition. Check microphone permissions.', 'error');
      }
    }
  },
  setLang(lang) {
    this.lang = lang;
    if (this.recognition) this.recognition.lang = lang;
  },
  dispose() {
    if (this.recognition) {
      this.recognition.stop();
      this.recognition = null;
    }
  }
};

/* Language selector UI */
const voiceLangSelector = (() => {
  const langs = [
    { key: 'en-IN', label: 'English (India)' },
    { key: 'en-US', label: 'English (US)' },
    { key: 'hi', label: 'Hindi' },
    { key: 'te', label: 'Telugu' }
  ];
  let currentIndex = 0;
  // Load saved preference from localStorage
  const savedLang = localStorage.getItem('cove:voice-lang');
  if (savedLang) {
    currentIndex = langs.findIndex(l => l.key === savedLang);
    if (currentIndex === -1) currentIndex = 0;
    VoiceRecognition.setLang(savedLang);
  }
  function render() {
    const selector = $('voice-lang-selector');
    if (!selector) return;
    selector.innerHTML = langs.map((l, i) => `
      <button class="voice-lang-chip${i === currentIndex ? ' selected' : ''}" data-lang="${l.key}" aria-label="Select ${l.label}">${l.label}</button>
    `).join('');
    // Add accessible keyboard navigation instructions
    selector.setAttribute('role', 'radiogroup');
    selector.querySelectorAll('.voice-lang-chip').forEach((chip, i) => {
      chip.setAttribute('role', 'radio');
      chip.setAttribute('aria-checked', String(i === currentIndex));
      chip.setAttribute('tabindex', i === currentIndex ? '0' : '-1');
      chip.addEventListener('click', () => {
        currentIndex = i;
        VoiceRecognition.setLang(langs[i].key);
        // Save preference to localStorage
        localStorage.setItem('cove:voice-lang', langs[i].key);
        render();
      });
    });
  }
  render();
  return { render, setLang: () => {} };
})();

/* MediaRecorder controller for voice messaging */
const VoiceRecorder = {
  mediaRecorder: null,
  audioChunks: [],
  isRecording: false,
  timerInterval: null,
  recordingTime: 0,
  onRecordingStart: null,
  onRecordingPause: null,
  onRecordingResume: null,
  onRecordingStop: null,
  onRecordingCancel: null,
  init() {
    if (!window.MediaRecorder) {
      console.warn('MediaRecorder not supported in this browser');
      return;
    }
    const composer = $('compose');
    // Create voice recording UI - hidden by default
    const existing = document.getElementById('voice-recorder-ui');
    if (existing) existing.remove();
    const ui = document.createElement('div');
    ui.id = 'voice-recorder-ui';
    ui.style.display = 'none'; // Hidden by default
    ui.innerHTML = `
      <div class="voice-recorder-controls">
        <button type="button" class="voice-btn voice-btn-start" id="voice-btn-start" aria-label="Start recording">Record</button>
        <button type="button" class="voice-btn voice-btn-pause" id="voice-btn-pause" aria-label="Pause recording" hidden>Pause</button>
        <button type="button" class="voice-btn voice-btn-resume" id="voice-btn-resume" aria-label="Resume recording" hidden>Resume</button>
        <button type="button" class="voice-btn voice-btn-stop" id="voice-btn-stop" aria-label="Stop recording">Stop</button>
        <button type="button" class="voice-btn voice-btn-cancel" id="voice-btn-cancel" aria-label="Cancel recording">Cancel</button>
      </div>
      <div class="voice-recorder-waveform">
        <div class="voice-waveform" id="voice-waveform"></div>
      </div>
      <div class="voice-recorder-timer" id="voice-timer">00:00</div>
    `;
    composer.parentNode.insertBefore(ui, composer);
    // Waveform animation
    this.waveformEl = $('voice-waveform');
    this.timerEl = $('voice-timer');
    this._animateWaveform();
  },
  _animateWaveform() {
    if (!this.waveformEl) return;
    const now = Date.now();
    const amplitude = Math.random() * 0.3 + 0.1;
    this.waveformEl.style.height = `${amplitude * 100}%`;
    this.waveformEl.style.transition = `height 50ms ease`;
    requestAnimationFrame(() => this._animateWaveform());
  },
  start() {
    if (this.isRecording) return;
    navigator.mediaDevices.getUserMedia({ audio: true }).then(stream => {
      this.audioChunks = [];
      this.isRecording = true;
      this.recordingTime = 0;
      // Set up MediaRecorder
      this.mediaRecorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
      this.mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) this.audioChunks.push(e.data);
      };
      this.mediaRecorder.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
      };
      this.mediaRecorder.start();
      // UI updates
      const startBtn = $('voice-btn-start');
      const pauseBtn = $('voice-btn-pause');
      const resumeBtn = $('voice-btn-resume');
      const stopBtn = $('voice-btn-stop');
      const cancelBtn = $('voice-btn-cancel');
      if (startBtn) { startBtn.hidden = true; startBtn.disabled = true; }
      if (pauseBtn) { pauseBtn.hidden = false; pauseBtn.disabled = false; }
      if (resumeBtn) { resumeBtn.hidden = true; resumeBtn.disabled = true; }
      if (stopBtn) { stopBtn.hidden = false; stopBtn.disabled = false; }
      if (cancelBtn) { cancelBtn.hidden = false; cancelBtn.disabled = false; }
      this.timerEl.textContent = '00:00';
      this.timerInterval = setInterval(() => {
        this.recordingTime++;
        const mins = Math.floor(this.recordingTime / 60).toString().padStart(2, '0');
        const secs = (this.recordingTime % 60).toString().padStart(2, '0');
        this.timerEl.textContent = `${mins}:${secs}`;
      }, 1000);
      this.onRecordingStart?.();
      // Periodic waveform update
      this._periodicWaveformUpdate(stream);
    }).catch(err => {
      console.error('Microphone access denied:', err);
      showToast('Microphone access denied. Please grant permission in browser settings.', 'error');
      this.isRecording = false;
      this._resetRecorderUI();
    });
  },
  _periodicWaveformUpdate(stream) {
    if (!this.isRecording || !this.mediaRecorder) return;
    if (window.AudioContext || window.webkitAudioContext) {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const analyser = ctx.createAnalyser();
      const source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);
      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      setInterval(() => {
        analyser.getByteFrequencyData(dataArray);
        const average = dataArray.reduce((a, b) => a + b, 0) / dataArray.length;
        if (this.waveformEl) {
          this.waveformEl.style.height = `${average / 256 * 100}%`;
        }
      }, 50);
    }
  },
  pause() {
    if (!this.isRecording || !this.mediaRecorder) return;
    this.mediaRecorder.pause();
    this.isRecording = false;
    clearInterval(this.timerInterval);
    if (this.onRecordingPause) this.onRecordingPause();
    const pauseBtn = $('voice-btn-pause');
    const resumeBtn = $('voice-btn-resume');
    const startBtn = $('voice-btn-start');
    if (pauseBtn) { pauseBtn.hidden = true; pauseBtn.disabled = true; }
    if (resumeBtn) { resumeBtn.hidden = false; resumeBtn.disabled = false; }
    if (startBtn) { startBtn.hidden = false; startBtn.disabled = false; }
    showToast('Recording paused', 'success');
  },
  resume() {
    if (!this.isRecording || !this.mediaRecorder) return;
    this.mediaRecorder.resume();
    this.isRecording = true;
    this.recordingTime -= Date.now() - this.resumeTime;
    clearInterval(this.timerInterval);
    this.timerInterval = setInterval(() => {
      this.recordingTime++;
      const mins = Math.floor(this.recordingTime / 60).toString().padStart(2, '0');
      const secs = (this.recordingTime % 60).toString().padStart(2, '0');
      this.timerEl.textContent = `${mins}:${secs}`;
    }, 1000);
    if (this.onRecordingResume) this.onRecordingResume();
    showToast('Recording resumed', 'success');
    const pauseBtn = $('voice-btn-pause');
    const resumeBtn = $('voice-btn-resume');
    const startBtn = $('voice-btn-start');
    if (pauseBtn) { pauseBtn.hidden = false; pauseBtn.disabled = false; }
    if (resumeBtn) { resumeBtn.hidden = true; resumeBtn.disabled = true; }
    if (startBtn) { startBtn.hidden = true; startBtn.disabled = true; }
  },
  stop() {
    if (!this.isRecording || !this.mediaRecorder) return;
    clearInterval(this.timerInterval);
    if (this.mediaRecorder) { this.mediaRecorder.stop(); }
    if (this.mediaRecorder && this.mediaRecorder.stream) { this.mediaRecorder.stream.getTracks().forEach(t => t.stop()); }
    this.isRecording = false;
    this.audioChunks = [];
    // Generate a preview blob
    const blob = new Blob(this.audioChunks, { type: 'audio/webm' });
    this.onRecordingStop?.(blob);
    this._resetRecorderUI();
  },
  cancel() {
    if (!this.isRecording) return;
    clearInterval(this.timerInterval);
    if (this.mediaRecorder) { this.mediaRecorder.stop(); }
    if (this.mediaRecorder && this.mediaRecorder.stream) { this.mediaRecorder.stream.getTracks().forEach(t => t.stop()); }
    this.isRecording = false;
    this.audioChunks = [];
    this._resetRecorderUI();
    showToast('Recording cancelled', 'success');
  },
  _resetRecorderUI() {
    const startBtn = $('voice-btn-start');
    const pauseBtn = $('voice-btn-pause');
    const resumeBtn = $('voice-btn-resume');
    const stopBtn = $('voice-btn-stop');
    const cancelBtn = $('voice-btn-cancel');
    if (startBtn) { startBtn.hidden = false; startBtn.disabled = false; }
    if (pauseBtn) { pauseBtn.hidden = true; pauseBtn.disabled = true; }
    if (resumeBtn) { resumeBtn.hidden = true; resumeBtn.disabled = true; }
    if (stopBtn) { stopBtn.hidden = true; stopBtn.disabled = true; }
    if (cancelBtn) { cancelBtn.hidden = true; cancelBtn.disabled = true; }
    this.waveformEl.style.height = '0%';
    this.timerEl.textContent = '00:00';
    // Hide the entire recorder UI when not recording
    const ui = document.getElementById('voice-recorder-ui');
    if (ui) ui.style.display = 'none';
  },
  dispose() {
    clearInterval(this.timerInterval);
    if (this.mediaRecorder && this.mediaRecorder.stream) { this.mediaRecorder.stream.getTracks().forEach(t => t.stop()); }
    this.mediaRecorder = null;
    this.audioChunks = [];
    const ui = document.getElementById('voice-recorder-ui');
    if (ui) ui.remove();
  }
};

/* Professional SVG microphone icon for voice messages */
const VoiceMessageIcon = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M12 3l6.06 5.94L18 8l-5.94 6.06L12 21l5.94-6.06L18 16l-6.06 5.94L12 13 3 21l6.06 5.94L6 8l5.94-6.06L12 3z"/></svg>`;

/* Voice message playback */
const VoicePlayer = {
  activeInstance: null,
  audio: null,
  timerInterval: null,
  speed: 1,
  init() {
    // Create playback controls template
    const existing = document.getElementById('voice-player-template');
    if (!existing) {
      const template = document.createElement('template');
      template.id = 'voice-player-template';
      template.innerHTML = `
        <!-- Voice message playback template -->
        <div class="voice-message-bubble" role="button" tabindex="0" aria-label="Voice message">
          <span class="voice-message-icon">${VoiceMessageIcon}</span>
          <span class="voice-message-duration" id="voice-duration">00:00</span>
          <input type="range" class="voice-message-seek" min="0" step="1" aria-label="Seek">
          <div class="voice-message-speed">
            <span class="voice-message-speed-current">1x</span>
            <span class="voice-message-speed-options">
              <button class="voice-message-speed-btn" data-speed="0.5" aria-label="0.5x speed">½</button>
              <button class="voice-message-speed-btn" data-speed="1" aria-label="1x speed">1x</button>
              <button class="voice-message-speed-btn" data-speed="1.5" aria-label="1.5x speed">1.5x</button>
              <button class="voice-message-speed-btn" data-speed="2" aria-label="2x speed">2x</button>
            </span>
          </div>
        </div>
      `;
      document.body.appendChild(template.content.firstChild);
    }
  },
  play(blob, messageElement) {
    // Stop any currently playing voice message
    this.stop();
    const audio = new Audio(URL.createObjectURL(blob));
    audio.playbackRate = this.speed;
    this.audio = audio;
    this.activeInstance = { audio, blob, element: messageElement };
    const durationEl = $('voice-duration');
    const seekEl = $('voice-message-seek');
    const speedCurrent = $('voice-message-speed-current');
    if (durationEl) durationEl.textContent = '00:00';
    if (seekEl) seekEl.max = 0;
    audio.addEventListener('durationchange', () => {
      if (audio.duration > 0) {
        seekEl.max = audio.duration;
        const mins = Math.floor(audio.duration / 60).toString().padStart(2, '0');
        const secs = (audio.duration % 60).toString().padStart(2, '0');
        if (durationEl) durationEl.textContent = `${mins}:${secs}`;
      }
    });
    audio.addEventListener('timeupdate', () => {
      if (seekEl) seekEl.value = audio.currentTime;
      const mins = Math.floor(audio.currentTime / 60).toString().padStart(2, '0');
      const secs = (audio.currentTime % 60).toString().padStart(2, '0');
      if (durationEl) durationEl.textContent = `${mins}:${secs}`;
    });
    audio.play().catch(err => {
      console.error('Playback failed:', err);
      showToast('Playback failed', 'error');
      this.stop();
    });
    // Speed control handlers
    const speedBtns = document.querySelectorAll('.voice-message-speed-btn');
    speedBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        const newSpeed = parseFloat(btn.dataset.speed);
        this.speed = newSpeed;
        if (audio) audio.playbackRate = newSpeed;
        if (speedCurrent) speedCurrent.textContent = `${newSpeed}x`;
      });
    });
    // Seek control
    if (seekEl) {
      seekEl.addEventListener('input', () => {
        audio.currentTime = parseFloat(seekEl.value);
      });
    }
    // When audio ends, clean up
    audio.addEventListener('ended', () => {
      this.stop();
      // Remove the playback controls from the bubble
      if (messageElement && messageElement.parentNode) {
        messageElement.parentNode.removeChild(messageElement);
      }
    });
  },
  stop() {
    if (this.audio) { this.audio.pause(); this.audio = null; }
    if (this.timerInterval) { clearInterval(this.timerInterval); this.timerInterval = null; }
    if (this.activeInstance) { this.activeInstance = null; }
    // Revoke the object URL to release resources
    if (URL && URL.revokeObjectURL) { URL.revokeObjectURL(this.audio ? URL.createObjectURL(this.audio.src) : ''); }
  }
};

/* Initialize voice features when DOM is ready */
document.addEventListener('DOMContentLoaded', () => {
  VoiceRecorder.init();
  VoicePlayer.init();
  VoiceRecognition.init();
  voiceLangSelector.render();
  
  // Connect voice-mic button to toggle voice recognition
  const voiceMicBtn = $('voice-mic');
  if (voiceMicBtn) {
    voiceMicBtn.addEventListener('click', () => {
      VoiceRecognition.toggle();
    });
  }
  
  // Connect voice language selector
  voiceLangSelector.render();
});

/* Helper: get selection text from composer */
function getSelectionText() {
  const composer = $('compose');
  const selection = window.getSelection().toString();
  return selection ? selection : '';
}

/* Helper: show toast */
function showToast(message, type = 'info') {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = message;
  toast.setAttribute('role', 'status');
  toast.setAttribute('aria-live', 'polite');
  const style = {
    position: 'fixed',
    bottom: '20px',
    left: '50%',
    transform: 'translateX(-50%)',
    background: 'var(--incoming)',
    color: 'var(--text)',
    padding: '10px 20px',
    borderRadius: 'var(--radius-sm)',
    zIndex: '1000',
    minWidth: '200px',
    boxShadow: 'var(--shadow)'
  };
  Object.keys(style).forEach(key => toast.style[key] = style[key]);
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
}

/* Helper: node creation (from existing chat.js) */
function node(type, className, text) {
  const el = document.createElement(type);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
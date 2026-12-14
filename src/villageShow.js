import { settings } from './settings.js';

const QUESTIONS = [
  {
    prompt: 'What is 6 × 7?',
    answers: ['36', '42', '48', '56'],
    correct: 1,
  },
  {
    prompt: 'Which planet is known as the Red Planet?',
    answers: ['Venus', 'Mars', 'Jupiter', 'Saturn'],
    correct: 1,
  },
  {
    prompt: 'How many sides does a triangle have?',
    answers: ['Two', 'Three', 'Four', 'Five'],
    correct: 1,
  },
  {
    prompt: 'Which animal says “moo”?',
    answers: ['Sheep', 'Dog', 'Cow', 'Duck'],
    correct: 2,
  },
];

export class VillageShow {
  constructor({ onWin, onClose }) {
    this.el = document.getElementById('village-show');
    this.progress = document.getElementById('show-progress');
    this.question = document.getElementById('show-question');
    this.answers = document.getElementById('show-answers');
    this.feedback = document.getElementById('show-feedback');
    this.closeButton = document.getElementById('show-close');
    this.onWin = onWin;
    this.onClose = onClose;
    this.current = 0;
    this.won = false;

    this.closeButton.addEventListener('click', () => this.close());
    this.el.addEventListener('keydown', (event) => {
      if (event.code === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.close();
        return;
      }
      const answerIndex = Number(event.code.replace('Digit', '')) - 1;
      if (/^Digit[1-4]$/.test(event.code)) {
        event.preventDefault();
        event.stopPropagation();
        this.answer(answerIndex);
      }
    });
  }

  get isOpen() {
    return !this.el.classList.contains('hidden');
  }

  open() {
    this.current = 0;
    this.won = settings.get('juanUnlocked');
    this._render();
    this.el.classList.remove('hidden');
    this.el.setAttribute('aria-hidden', 'false');
    (this.el.querySelector('.show-answer') || this.closeButton).focus();
    this._speak(QUESTIONS[this.current].prompt);
  }

  close() {
    if (!this.isOpen) return;
    this._hide();
    this._stopSpeaking();
    this.onClose?.();
  }

  _hide() {
    this.el.classList.add('hidden');
    this.el.setAttribute('aria-hidden', 'true');
  }

  _speak(text) {
    if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 0.94;
    utterance.pitch = 0.82;
    window.speechSynthesis.speak(utterance);
  }

  _stopSpeaking() {
    window.speechSynthesis?.cancel();
  }

  answer(index) {
    if (!this.isOpen || this.won) return;
    if (index !== QUESTIONS[this.current].correct) {
      this._render('Not quite — try again. There is no attempt limit.', 'wrong');
      this.el.querySelector('.show-answer')?.focus();
      this._speak('Not quite. Try again.');
      return;
    }

    this.current += 1;
    if (this.current === QUESTIONS.length) {
      this.won = true;
      this._hide();
      this._stopSpeaking();
      this.onWin?.();
      return;
    }
    this._render('Correct!', 'correct');
    this.el.querySelector('.show-answer')?.focus();
    this._speak(QUESTIONS[this.current].prompt);
  }

  _render(message = '', state = '') {
    this.feedback.textContent = message;
    this.feedback.className = `show-feedback ${state}`;
    this.answers.replaceChildren();

    if (this.won) {
      this.progress.textContent = 'VILLAGE QUIZ CHAMPION';
      this.question.textContent = 'The prize box is open!';
      this.feedback.textContent = 'Juan Beel is unlocked as a companion and playable character.';
      this.feedback.className = 'show-feedback correct';
      this.closeButton.textContent = 'Return to the village';
      return;
    }

    const item = QUESTIONS[this.current];
    this.progress.textContent = `QUESTION ${this.current + 1} OF ${QUESTIONS.length} · UNLIMITED TRIES`;
    this.question.textContent = `“${item.prompt}”`;
    this.closeButton.textContent = 'Leave the show';
    item.answers.forEach((answer, index) => {
      const button = document.createElement('button');
      button.className = 'show-answer';
      button.type = 'button';
      button.textContent = `${index + 1}. ${answer}`;
      button.addEventListener('click', () => this.answer(index));
      this.answers.appendChild(button);
    });
  }
}

/* global document, clearTimeout, setTimeout */

// Plays a recorded terminal run again, line by line, at the speed it had times
// SPEED. The whole output is in the page from the start, so a reader, a screen
// reader and a page without this script have all of it. Nothing moves until
// the button is pressed, and a second press pauses.
const SPEED = 4;
const MS_PER_SECOND = 1000;

for (const button of document.querySelectorAll("[data-replay]")) {
  const rows = [
    ...document
      .getElementById(button.dataset.replay)
      .querySelectorAll("[data-at]"),
  ];
  const secondsOf = (row) => Number(row.dataset.at);
  let next = rows.length;
  let timer = 0;

  const label = (text) => {
    button.textContent = text;
    button.setAttribute("aria-label", `${text} the recorded run`);
  };
  const step = () => {
    if (next === rows.length) {
      timer = 0;
      label("replay");
      return;
    }
    const before = next ? secondsOf(rows[next - 1]) : 0;
    timer = setTimeout(
      () => {
        rows[next].classList.remove("waiting");
        next += 1;
        step();
      },
      ((secondsOf(rows[next]) - before) * MS_PER_SECOND) / SPEED,
    );
  };

  label("replay");
  button.hidden = false;
  button.addEventListener("click", () => {
    if (timer) {
      clearTimeout(timer);
      timer = 0;
      label("resume");
      return;
    }
    if (next === rows.length) {
      for (const row of rows) row.classList.add("waiting");
      next = 0;
    }
    label("pause");
    step();
  });
}

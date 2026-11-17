// Projector-level UI: alert boxes (Lingo `alert`, modal) and the quit screen.

export class UI {
  constructor(container) { this.container = container; }

  alert(message) {
    return new Promise(resolve => {
      const box = document.createElement("div");
      box.className = "pxp-alert";
      box.setAttribute("role", "alertdialog");
      box.setAttribute("aria-modal", "true");
      const p = document.createElement("p");
      p.textContent = message.replace(/\r/g, "\n");
      const ok = document.createElement("button");
      ok.type = "button";
      ok.textContent = "OK";
      const done = () => { box.remove(); document.removeEventListener("keydown", onKey, true); resolve(); };
      const onKey = e => { if (e.key === "Enter" || e.key === "Escape") { e.stopPropagation(); e.preventDefault(); done(); } };
      ok.addEventListener("click", e => { e.stopPropagation(); done(); });
      box.addEventListener("pointerdown", e => e.stopPropagation());
      box.addEventListener("pointerup", e => e.stopPropagation());
      document.addEventListener("keydown", onKey, true);
      box.append(p, ok);
      this.container.appendChild(box);
      ok.focus();
    });
  }

  quit() {
    const box = document.createElement("div");
    box.className = "pxp-quit";
    const p = document.createElement("p");
    p.textContent = "Punto per Punto è terminato.";
    const again = document.createElement("button");
    again.type = "button";
    again.textContent = "Gioca ancora";
    again.addEventListener("click", () => location.reload());
    box.append(p, again);
    this.container.appendChild(box);
  }
}

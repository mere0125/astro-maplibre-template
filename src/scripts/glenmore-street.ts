function bindStreetRoom(room: HTMLDialogElement) {
  const opening = room.closest<HTMLElement>("[data-garden-opening]");
  const trigger = opening?.querySelector<HTMLAnchorElement>("[data-street-open]");
  if (!trigger || typeof room.showModal !== "function") return;
  const images = Array.from(room.querySelectorAll<HTMLImageElement>("[data-street-still]"));
  const markers = Array.from(room.querySelectorAll<SVGCircleElement>("[data-street-point]"));
  const slider = room.querySelector<HTMLInputElement>("[data-street-range]")!;
  const play = room.querySelector<HTMLButtonElement>("[data-street-play]")!;
  const time = room.querySelector<HTMLTimeElement>("[data-street-time]")!;
  const original = room.querySelector<HTMLAnchorElement>("[data-street-original]")!;
  const body = room.querySelector<HTMLElement>(".street-body")!;
  const panel = room.querySelector<HTMLElement>("[data-panorama-panel]")!;
  const pano = panel.querySelector("iframe")!;
  const turn = room.querySelector<HTMLButtonElement>("[data-panorama-open]")!;
  const back = room.querySelector<HTMLButtonElement>("[data-film-back]")!;
  let returnScroll = 0;
  let current = 0;
  let timer: number | undefined;
  let playback = 0;
  let imagesReady: Promise<unknown> | undefined;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");

  function showFrame(index: number) {
    current = index;
    for (const [i, img] of images.entries()) {
      const active = i === index;
      img.classList.toggle("shown", active);
      img.setAttribute("aria-hidden", String(!active));
      markers[i].classList.toggle("current", active);
      markers[i].setAttribute("r", active ? ".17" : ".084");
    }
    const frame = images[index];
    slider.value = String(index);
    slider.setAttribute("aria-valuetext", frame.dataset.time + ", photograph " + (index + 1) + " of " + images.length);
    time.textContent = frame.dataset.time!;
    original.href = frame.dataset.source!;
  }

  function stop() {
    playback++;
    window.clearInterval(timer);
    timer = undefined;
    play.textContent = current === images.length - 1 ? "Walk it again" : "Play the five seconds";
  }

  function togglePlayback() {
    if (timer !== undefined || play.getAttribute("aria-busy") === "true") {
      stop();
      play.removeAttribute("aria-busy");
      return;
    }
    if (current === images.length - 1) showFrame(0);
    const revision = ++playback;
    play.textContent = "Hold this frame";
    play.setAttribute("aria-busy", "true");
    void imagesReady?.then(() => {
      if (revision !== playback) return;
      play.removeAttribute("aria-busy");
      timer = window.setInterval(() => {
        showFrame(current + 1);
        if (current === images.length - 1) stop();
      }, 1000);
    });
  }

  trigger.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    returnScroll = window.scrollY;
    if (!imagesReady) {
      for (const img of images) {
        if (img.dataset.srcset) {
          img.sizes = "(max-width: 740px) 100vw, 75vw";
          img.srcset = img.dataset.srcset;
        }
        img.src = img.dataset.image!;
      }
      imagesReady = Promise.allSettled(images.map(img => img.decode()));
    }
    showFrame(0);
    stop();
    body.hidden = false;
    panel.hidden = true;
    room.showModal();
    room.scrollTop = 0;
    document.dispatchEvent(new CustomEvent("atlas:street-view", {detail:{open:true}}));
  });
  function interrupt() {
    stop();
    play.removeAttribute("aria-busy");
  }
  play.addEventListener("click", togglePlayback);
  slider.addEventListener("input", () => { showFrame(Number(slider.value)); interrupt(); });
  room.querySelector("[data-street-close]")?.addEventListener("click", () => room.close());
  room.addEventListener("click", (e) => { if (e.target === room) room.close(); });
  turn.addEventListener("click", () => {
    interrupt();
    body.hidden = true;
    panel.hidden = false;
    pano.src = pano.dataset.panoramaSrc!;
    room.scrollTop = 0;
    back.focus({preventScroll:true});
  });
  back.addEventListener("click", () => {
    panel.hidden = true;
    pano.removeAttribute("src");
    body.hidden = false;
    turn.focus({preventScroll:true});
  });
  room.addEventListener("close", () => {
    interrupt();
    pano.removeAttribute("src");
    document.dispatchEvent(new CustomEvent("atlas:street-view", {detail:{open:false}}));
    trigger.focus({preventScroll:true});
    window.scrollTo({top:returnScroll, behavior:"instant"});
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) interrupt(); });
  reduce.addEventListener("change", interrupt);
}
document.querySelectorAll<HTMLDialogElement>("[data-street-room]").forEach(bindStreetRoom);

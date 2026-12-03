// The narrative and evidence remain readable without these enhancements.
document.querySelectorAll<HTMLElement>("[data-time-wipe]").forEach((figure) => {
 const slider = figure.querySelector<HTMLInputElement>('input[type="range"]');
 if (!slider) return;
 slider.addEventListener("input", () => {
  figure.style.setProperty("--wipe", slider.value + "%");
  slider.setAttribute("aria-valuetext", "1996 image covers " + slider.value + " percent of the frame");
 });
});
const header = document.querySelector<HTMLElement>(".atlas-header");
const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('.atlas-header nav a[href^="#"]'));
const updateProgress = () => {
 const extent = document.documentElement.scrollHeight - innerHeight;
 header?.style.setProperty("--atlas-progress", String(extent > 0 ? Math.min(1,Math.max(0,scrollY/extent)):0));
};
let queued = false;
addEventListener("scroll", () => {
 if (queued) return;
 queued = true;
 requestAnimationFrame(() => { updateProgress(); queued = false; });
}, {passive:true});
addEventListener("resize",updateProgress,{passive:true});
updateProgress();
if ("IntersectionObserver" in window) {
 const observer = new IntersectionObserver((entries) => {
  const visible = entries.filter(e=>e.isIntersecting).sort((a,b)=>b.intersectionRatio-a.intersectionRatio)[0];
  if (!visible) return;
  links.forEach(link=>{
   if (link.hash==="#"+visible.target.id) link.setAttribute("aria-current","location");
   else link.removeAttribute("aria-current");
  });
 },{rootMargin:"-10% 0px -55% 0px",threshold:[0,.1,.3]});
 links.forEach(link=>{const section=document.getElementById(link.hash.slice(1));if(section)observer.observe(section)});
 const opening=document.getElementById("opening");
 if(opening)observer.observe(opening);
}

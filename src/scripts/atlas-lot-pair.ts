type PairYear = "1996" | "2018" | "2022";
type PairParcel = {
  bbl: string;
  address: string;
  condition_1996: string;
  condition_2018: string;
  veg_pct: number;
  current_status: string;
  history_group: "open_in_both" | "built_then_open";
  history_label: string;
  images: Record<PairYear, string>;
};
type PairSide = "left" | "right";

document.querySelectorAll<HTMLElement>("[data-lot-pair]").forEach((root) => {
  if (root.dataset.pairInitialized) return;
  const dataNode = root.querySelector<HTMLScriptElement>("[data-pair-data]");
  const configNode = root.querySelector<HTMLScriptElement>("[data-pair-config]");
  const sideNodes = {
    left: root.querySelector<HTMLElement>('[data-pair-side="left"]'),
    right: root.querySelector<HTMLElement>('[data-pair-side="right"]'),
  };
  if (!dataNode || !configNode || !sideNodes.left || !sideNodes.right) return;
  let parcels: PairParcel[];
  let evidenceBase: string;
  try {
    parcels = JSON.parse(dataNode.textContent || "[]") as PairParcel[];
    evidenceBase = (JSON.parse(configNode.textContent || "{}") as { evidenceBase: string }).evidenceBase;
  } catch { return; }
  const byId = new Map(parcels.map((parcel) => [parcel.bbl, parcel]));
  if (!byId.has("3037250012") || !byId.has("3040630052")) return;
  root.dataset.pairInitialized = "true";
  const selections: Record<PairSide, string> = { left: "3037250012", right: "3040630052" };
  let year: PairYear = "2022";
  let displayed: { left: string; right: string; year: PairYear } = { left: selections.left, right: selections.right, year };
  let revision = 0;
  const loading = root.querySelector<HTMLElement>("[data-pair-loading]");
  const prepareImage = async (src: string) => {
    const candidate = new Image();
    candidate.decoding = "async";
    candidate.src = src;
    await candidate.decode();
    if (!candidate.naturalWidth) throw new Error("Photograph has no image pixels");
  };
  const text = (selector: string, value: string) => {
    const target = root.querySelector<HTMLElement>(selector);
    if (target) target.textContent = value;
  };
  const imageCondition = (parcel: PairParcel) => year === "2022"
    ? "USDA NAIP aerial photograph"
    : (year === "1996" ? parcel.condition_1996 : parcel.condition_2018) === "open ground"
      ? "Open ground visible in the photograph"
      : "Building visible in the photograph";
  const renderSide = (side: PairSide) => {
    const parcel = byId.get(selections[side])!;
    const node = sideNodes[side]!;
    const select = node.querySelector<HTMLSelectElement>("[data-pair-select]")!;
    const image = node.querySelector<HTMLImageElement>("[data-pair-image]")!;
    const photoYear = node.querySelector<HTMLElement>("[data-pair-photo-year]")!;
    const address = node.querySelector<HTMLElement>("[data-pair-address]")!;
    const condition = node.querySelector<HTMLElement>("[data-pair-photo-condition]")!;
    const identification = node.querySelector<HTMLElement>("[data-pair-id]")!;
    const link = node.querySelector<HTMLAnchorElement>("[data-pair-evidence]")!;
    const archive = node.querySelector<HTMLAnchorElement>("[data-pair-archive]")!;
    select.value = parcel.bbl;
    for (const option of select.options) option.disabled = option.value === selections[side === "left" ? "right" : "left"];
    image.src = parcel.images[year];
    image.alt = year === "2022"
      ? "2022 NAIP aerial photograph of " + parcel.address + ", with the current parcel outlined."
      : year + " NYC aerial photograph of " + parcel.address + ", with the current parcel outlined; " + imageCondition(parcel).toLowerCase() + ".";
    photoYear.textContent = year;
    address.textContent = parcel.address;
    condition.textContent = imageCondition(parcel);
    identification.textContent = "BBL " + parcel.bbl;
    link.href = evidenceBase + "?parcel=" + encodeURIComponent(parcel.bbl);
    archive.dataset.pairArchive = parcel.bbl;
    text('[data-pair-table-address="' + side + '"]', parcel.address);
    text('[data-pair-history="' + side + '"]', parcel.history_label);
    text('[data-pair-measure="' + side + '"]', parcel.veg_pct.toFixed(1) + "%");
    text('[data-pair-record="' + side + '"]', "Coded vacant");
  };
  const render = async () => {
    const currentRevision = ++revision;
    const requestedYear = year;
    const changes = (["left", "right"] as PairSide[]).some((side) => {
      const image = sideNodes[side]!.querySelector<HTMLImageElement>("[data-pair-image]")!;
      return image.getAttribute("src") !== byId.get(selections[side])!.images[requestedYear];
    });
    if (changes) {
      if (loading) loading.textContent = "Opening both " + requestedYear + " photographs…";
      try {
        await Promise.all((["left", "right"] as PairSide[]).map((side) => prepareImage(byId.get(selections[side])!.images[requestedYear])));
      } catch {
        if (currentRevision !== revision) return;
        selections.left = displayed.left;
        selections.right = displayed.right;
        year = displayed.year;
        renderSide("left");
        renderSide("right");
        root.querySelectorAll<HTMLInputElement>('input[name="pair-photo-year"]').forEach((radio) => { radio.checked = radio.value === year; });
        if (loading) loading.textContent = "The photographs could not open. The previous comparison is still shown.";
        return;
      }
    }
    if (currentRevision !== revision) return;
    renderSide("left");
    renderSide("right");
    displayed = { left: selections.left, right: selections.right, year };
    if (loading) loading.textContent = "";
    if (changes && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      root.querySelectorAll<HTMLImageElement>("[data-pair-image]").forEach((image) => {
        image.animate([{ opacity: .72 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
      });
    }
    const left = byId.get(selections.left)!;
    const right = byId.get(selections.right)!;
    const reading = left.history_group === right.history_group
      ? left.history_group === "open_in_both"
        ? "These two lots have matching readings in 1996 and 2018. Their 2022 vegetation measurements add a different kind of evidence."
        : "A building is visible on each lot in 1996, and both look open in 2018. Their 2022 measurements record a later surface."
      : "A building is visible in only one of the 1996 photographs. Both lots look open in 2018, and both are coded vacant in 2026.";
    text("[data-pair-reading]", reading);
    root.querySelectorAll<HTMLButtonElement>("[data-pair-preset]").forEach((button) => {
      const expectedRight = button.dataset.pairPreset === "matching" ? "3040630052" : "3037750150";
      button.setAttribute("aria-pressed", String(selections.left === "3037250012" && selections.right === expectedRight));
    });
  };
  (["left", "right"] as PairSide[]).forEach((side) => {
    const select = sideNodes[side]!.querySelector<HTMLSelectElement>("[data-pair-select]")!;
    select.disabled = false;
    select.addEventListener("change", () => {
      if (!byId.has(select.value) || select.value === selections[side === "left" ? "right" : "left"]) {
        select.value = selections[side];
        return;
      }
      selections[side] = select.value;
      void render();
    });
  });
  root.querySelector<HTMLFieldSetElement>(".pair-years")!.disabled = false;
  root.querySelectorAll<HTMLInputElement>('input[name="pair-photo-year"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      if (!["1996", "2018", "2022"].includes(radio.value)) return;
      year = radio.value as PairYear;
      void render();
    });
  });
  root.querySelectorAll<HTMLButtonElement>("[data-pair-preset]").forEach((button) => {
    button.disabled = false;
    button.addEventListener("click", () => {
      const right = button.dataset.pairPreset === "matching" ? "3040630052" : "3037750150";
      if (!byId.has(right)) return;
      selections.left = "3037250012";
      selections.right = right;
      void render();
    });
  });
  root.querySelectorAll<HTMLAnchorElement>("[data-pair-archive]").forEach((link) => {
    link.addEventListener("click", () => {
      const bbl = link.dataset.pairArchive;
      if (bbl && byId.has(bbl)) window.dispatchEvent(new CustomEvent("atlas:parcel-select", { detail: { bbl } }));
    });
  });
  void render();
});

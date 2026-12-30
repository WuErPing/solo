// This code executes in the same opaque sandbox as the reader observer.
// Do not expose the parent document, user files, or any native actions.
export const readerTools = String.raw`
    // A sparse wireframe avoids capturing pixels or walking a long report.
    let dimensions = "";
    function outline(w, h) {
      const key = [w,h,innerWidth,factor].join();
      if (key === dimensions) return;
      dimensions = key;
      let nodes = document.body.children;
      for (let depth = 0; depth < 4 && nodes.length === 1 && nodes[0].childElementCount; depth++) {
        nodes = nodes[0].children;
      }
      const boxes = [];
      const norm = x => Math.max(0, Math.min(1000, Math.round(x * 1000)));
      const count = Math.min(32, nodes.length);
      for (let i = 0; i < count; i++) {
        const r = nodes[Math.floor(i * nodes.length / count)].getBoundingClientRect();
        if (r.width && r.height) boxes.push([norm((r.left+scrollX)/w), norm((r.top+scrollY)/h), norm(r.width/w), norm(r.height/h)]);
      }
      send("outline", JSON.stringify(boxes));
    }

    const highlights = document.createElement("style");
    highlights.textContent = "::highlight(solo-hits){background:#ffe785;color:#292617}::highlight(solo-current){background:#f89c53;color:#191916}";
    document.head.appendChild(highlights);
    let hits = [], current = -1, previousQuery = "";
    const marks = globalThis.CSS?.highlights;
    function find(query, step) {
      marks?.delete("solo-current");
      if (!step || query !== previousQuery) {
        marks?.delete("solo-hits");
        previousQuery = query;
        hits = [];
        current = -1;
        if (!query) return;
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const needle = query.toLowerCase();
        for (let node = walker.nextNode(); node && hits.length < 1000; node = walker.nextNode()) {
          if (node.parentElement.closest("script,style,noscript,template,[hidden]")) continue;
          const value = node.data.toLowerCase();
          for (let pos = 0; hits.length < 1000; pos += needle.length) {
            pos = value.indexOf(needle, pos);
            if (pos < 0 || pos + needle.length > node.length) break;
            if (!node.parentElement.getClientRects().length) break;
            const range = new Range();
            range.setStart(node, pos);
            range.setEnd(node, pos + needle.length);
            hits.push(range);
          }
        }
        if (marks) marks.set("solo-hits", new Highlight(...hits));
      }
      if (hits.length) {
        current = (current + (step || 1) + hits.length) % hits.length;
        const hit = hits[current];
        if (marks) marks.set("solo-current", new Highlight(hit));
        else { getSelection().removeAllRanges(); getSelection().addRange(hit); }
        const parent = hit.startContainer.parentElement;
        parent.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
        // A very wide block can intersect the viewport even if the match
        // is off screen. Position the actual range in scrollable parents.
        let node = parent;
        for (let i = 0; i < 16 && node && node !== document.body; i++, node = node.parentElement) {
          if (node.scrollWidth <= node.clientWidth) continue;
          const bounds = node.getBoundingClientRect(), match = hit.getBoundingClientRect();
          if (bounds.width > 0 && (match.left < bounds.left || match.right > bounds.right)) {
            node.scrollLeft += (match.left - bounds.left - bounds.width / 2) * node.offsetWidth / bounds.width;
          }
        }
        const rect = hit.getBoundingClientRect();
        const left = rect.left < 0 || rect.right > innerWidth ? rect.left - innerWidth / 2 : 0;
        const top = rect.top < 0 || rect.bottom > innerHeight ? rect.top - innerHeight / 2 : 0;
        if (left || top) scrollBy({ left, top, behavior: "instant" });
      }
      send("matches", (current + 1) + "/" + hits.length + (hits.length === 1000 ? "+" : ""));
    }

    function command(a) {
      switch (a.kind) {
        case "find":
          if (typeof a.query === "string" && a.query.length <= 160 && [-1,0,1].includes(a.step)) find(a.query, a.step);
          break;
        case "scale":
          if (Number.isFinite(a.value)) magnify(a.value);
          break;
        case "jump":
          if (Number.isFinite(a.x) && Number.isFinite(a.y))
            scrollTo(a.x * root.scrollWidth - innerWidth / 2, a.y * root.scrollHeight - innerHeight / 2);
          break;
        case "styles": {
          const styles = [...document.querySelectorAll("style")].filter(el => el !== highlights);
          if (!Array.isArray(a.sheets) || styles.length !== a.sheets.length) {
            send("style-failed");
            break;
          }
          styles.forEach((el, index) => { if (el.textContent !== a.sheets[index]) el.textContent = a.sheets[index]; });
          dimensions = "";
          if (zoom === "fit") magnify("fit");
          publish();
          break;
        }
      }
    }

    let selectionTimer;
    document.addEventListener("selectionchange", () => {
      clearTimeout(selectionTimer);
      selectionTimer = setTimeout(() => {
        const text = getSelection()?.toString().trim();
        if (text) send("selection", text);
      }, 120);
    });
    addEventListener("click", e => {
      if (!interactive(e.target) && !getSelection()?.toString() && e.isTrusted) send("reveal");
    }, true);

    // Announce scroll intent only after a real drag, not during restore,
    // programmatic search, or a viewport resize caused by hiding chrome.
    let lastY = scrollY, scrollUntil = 0;
    function intent(e) {
      if (!e.isTrusted) return;
      scrollUntil = performance.now() + 420;
    }
    addEventListener("wheel", e => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && !e.ctrlKey) intent(e);
    }, {passive:true});
    addEventListener("touchmove", e => { if (e.touches.length === 1) intent(e); }, {passive:true});
    addEventListener("scroll", () => {
      if (pinch || performance.now() >= scrollUntil) {
        lastY = scrollY;
      } else if (Math.abs(scrollY - lastY) >= 42) {
        send(scrollY > lastY && scrollY > 90 ? "hide" : "reveal");
        lastY = scrollY;
        scrollUntil = 0;
      }
    });
    function smartFit() {
      const width = root.scrollWidth;
      if (!width || width <= innerWidth) return;
      const base = parseFloat(getComputedStyle(document.body).fontSize) || 16;
      const legible = Math.min(1, Math.max(.7, 14 / base));
      const ratio = innerWidth / width;
      // Preserve a readable size on very wide reports. The explicit Fit
      // action is always available to see the whole page at once.
      size(Math.max(legible, ratio));
    }
    if (!saved) smartFit();
    publish();
  `;

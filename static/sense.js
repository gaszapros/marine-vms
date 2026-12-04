/* Контур наблюдения: класс, трек, движение и события по кадру. */
window.Sense = (() => {
  const cameras = new Map();
  const COOL = 20000;

  function iou(left, right) {
    const x1 = Math.max(left.x, right.x);
    const y1 = Math.max(left.y, right.y);
    const x2 = Math.min(left.x + left.w, right.x + right.w);
    const y2 = Math.min(left.y + left.h, right.y + right.h);
    const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    const union = left.w * left.h + right.w * right.h - inter;
    return union <= 0 ? 0 : inter / union;
  }

  function family(category) {
    if (category === "car" || category === "freight") return "ground";
    if (category === "aerial" || category === "drone") return "air";
    return category;
  }

  function near(left, right) {
    const dx = left.x + left.w / 2 - (right.x + right.w / 2);
    const dy = left.y + left.h / 2 - (right.y + right.h / 2);
    return Math.hypot(dx, dy) < Math.max(left.w, left.h, right.w, right.h) * 1.4;
  }

  function blank(id) {
    return {
      id,
      vesselId: "",
      vesselName: "",
      tracks: [],
      next: 1,
      counts: [],
      busy: 0,
      anomaly: "",
      anomalyAt: 0,
      sent: new Map(),
      seq: 0,
    };
  }

  function allow(state, key, now) {
    const at = state.sent.get(key) || 0;
    if (now - at < COOL) return false;
    state.sent.set(key, now);
    return true;
  }

  function phrase(motion) {
    if (!motion) return "";
    if (motion.character === "стоит") return "стоит на месте";
    return `${motion.character}, ${motion.direction}, ${motion.pace}`;
  }

  function motionOf(track) {
    const trail = track.trail.slice(-6);
    if (trail.length < 4) return null;
    const first = trail[0];
    const last = trail[trail.length - 1];
    const dt = Math.max(0.4, (last.t - first.t) / 1000);
    const dx = (last.x - first.x) / dt;
    const dy = (last.y - first.y) / dt;
    const speed = Math.hypot(dx, dy);
    const grown = last.h > first.h * 1.22;
    const shrunk = last.h < first.h * 0.78;
    if (speed < 0.02) {
      return { character: "стоит", direction: "на месте", pace: "без хода", speed, dx, dy };
    }
    let character = "проходит";
    if (grown) character = "приближается";
    else if (shrunk) character = "удаляется";
    let direction = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? "вправо" : "влево") : (dy > 0 ? "вниз" : "вверх");
    if (Math.abs(dx) > 0.025 && Math.abs(dy) > 0.025) {
      direction = `${dx > 0 ? "вправо" : "влево"}-${dy > 0 ? "вниз" : "вверх"}`;
    }
    const pace = speed < 0.05 ? "медленно" : speed < 0.12 ? "ровно" : "быстро";
    return { character, direction, pace, speed, dx, dy };
  }

  function makeEvent(state, track, cam, now, kind, title, severity) {
    state.seq += 1;
    return {
      id: `ev-${now}-${track.id}-${kind}-${state.seq}`,
      at: now,
      kind,
      title,
      severity,
      category: track.category,
      label: track.label,
      trackId: track.id,
      cameraId: cam.id,
      cameraName: cam.name,
      vesselId: cam.vesselId || "",
      vesselName: cam.vesselName || "",
    };
  }

  function activityOf(track, tracks) {
    if (track.category !== "person" || !track.motion || track.hits < 5) return "";
    const solid = tracks.filter((other) => other.hits >= 4);
    if (solid.some((other) => other !== track && other.category === "vessel" && (iou(track, other) > 0.01 || near(track, other)))) return "у борта";
    if (solid.some((other) => other !== track && other.category === "freight" && (iou(track, other) > 0.01 || near(track, other)))) return "у груза";
    if (track.motion.character === "стоит") return "стоит";
    return `идёт ${track.motion.direction}`;
  }

  function inSky(track) {
    return track.y + track.h / 2 < 0.42;
  }

  function plausible(box) {
    const ratio = box.w / Math.max(box.h, 0.001);
    const midY = box.y + box.h / 2;
    if (box.w <= 0 || box.h <= 0) return false;
    if (box.category === "vessel") {
      if (box.score < 0.34) return false;
      if (ratio < 0.5 || ratio > 6.5) return false;
      if (box.w < 0.012 || box.h < 0.012 || box.w > 0.75 || box.h > 0.72) return false;
      if (midY < 0.12 || midY > 0.98) return false;
      if (ratio > 5 && box.h < 0.05) return false;
      return true;
    }
    if (box.category === "person") {
      if (box.score < 0.5) return false;
      if (ratio > 0.72) return false;
      if (box.h < 0.05 || box.h > 0.55 || box.w > 0.16) return false;
      return true;
    }
    if (box.category === "car") {
      if (box.score < 0.55) return false;
      if (ratio < 1.05 || ratio > 2.8) return false;
      if (box.w < 0.035 || box.w > 0.22 || box.h > 0.16) return false;
      return true;
    }
    if (box.category === "freight") {
      if (box.score < 0.55) return false;
      if (ratio < 1.0 || ratio > 3.2) return false;
      if (box.w < 0.05 || box.w > 0.36 || box.h > 0.28) return false;
      return true;
    }
    if (box.category === "aerial" || box.category === "drone") {
      if (box.score < 0.72) return false;
      if (midY > 0.36) return false;
      if (box.w < 0.015 || box.h < 0.015 || box.w > 0.1 || box.h > 0.1) return false;
      return true;
    }
    return false;
  }

  function dropQuay(boxes) {
    const vessels = boxes.filter((box) => box.category === "vessel");
    const rest = boxes.filter((box) => box.category !== "vessel");
    const drop = new Set();
    const flatEdge = (box) => box.w / Math.max(box.h, 0.001) > 3.4 && box.h < 0.055;
    for (let i = 0; i < vessels.length; i += 1) {
      for (let j = i + 1; j < vessels.length; j += 1) {
        const left = vessels[i].x <= vessels[j].x ? vessels[i] : vessels[j];
        const right = left === vessels[i] ? vessels[j] : vessels[i];
        const gap = right.x - (left.x + left.w);
        const touching = gap < 0.03 || iou(vessels[i], vessels[j]) > 0.08;
        if (flatEdge(vessels[i]) && flatEdge(vessels[j]) && touching) {
          drop.add(i);
          drop.add(j);
        }
      }
    }
    return rest.concat(vessels.filter((_, index) => !drop.has(index)));
  }

  function sanitize(objects) {
    return dropQuay((objects || []).filter(plausible));
  }

  function confirmed(track) {
    return track.hits >= 3 && track.stable >= 2;
  }

  function observe(cam, objects, now) {
    objects = sanitize(objects);
    const state = cameras.get(cam.id) || blank(cam.id);
    state.vesselId = cam.vesselId || "";
    state.vesselName = cam.vesselName || "";
    cameras.set(cam.id, state);
    const used = new Set();
    for (const track of state.tracks) {
      let best = -1;
      let bestScore = 0;
      objects.forEach((obj, index) => {
        if (used.has(index)) return;
        const score = iou(track, obj);
        const same = obj.category === track.category;
        const kin = family(obj.category) === family(track.category);
        const dist = Math.hypot((track.x + track.w / 2) - (obj.x + obj.w / 2), (track.y + track.h / 2) - (obj.y + obj.h / 2));
        const close = same && dist < Math.max(track.w, track.h, obj.w, obj.h, 0.03);
        const ok = (same && (score > 0.15 || close)) || (kin && score > 0.28) || score > 0.5;
        if (!ok || score <= bestScore) return;
        bestScore = score;
        best = index;
      });
      if (best < 0) continue;
      used.add(best);
      const obj = objects[best];
      track.x = obj.x;
      track.y = obj.y;
      track.w = obj.w;
      track.h = obj.h;
      if (family(obj.category) === family(track.category)) track.stable += 1;
      else track.stable = 1;
      track.category = obj.category;
      track.label = obj.label;
      track.score = obj.score || 0;
      track.seen = now;
      track.hits += 1;
      track.trail.push({ x: obj.x + obj.w / 2, y: obj.y + obj.h / 2, h: obj.h, t: now });
      if (track.trail.length > 14) track.trail.shift();
    }
    objects.forEach((obj, index) => {
      if (used.has(index)) return;
      state.tracks.push({
        id: state.next,
        category: obj.category,
        label: obj.label,
        score: obj.score || 0,
        x: obj.x,
        y: obj.y,
        w: obj.w,
        h: obj.h,
        born: now,
        seen: now,
        hits: 1,
        stable: 1,
        trail: [{ x: obj.x + obj.w / 2, y: obj.y + obj.h / 2, h: obj.h, t: now }],
        told: {},
        closing: 0,
        moved: false,
        operation: "",
        activity: "",
        maritime: "",
        aerial: "",
      });
      state.next += 1;
    });
    state.tracks = state.tracks.filter((track) => now - track.seen < 2500);
    const events = [];
    for (const track of state.tracks) {
      const motion = motionOf(track);
      track.motion = motion;
      if (motion && motion.character === "проходит" && motion.speed >= 0.04) track.moved = true;
      if (motion && motion.character === "приближается") track.closing += 1;
      else if (motion && motion.character === "удаляется") track.closing = Math.max(0, track.closing - 1);
      track.activity = activityOf(track, state.tracks);
      track.operation = "";
      track.maritime = "";
      track.aerial = "";
      if (!confirmed(track)) continue;
      if (!track.told.seen && allow(state, `${track.id}:object`, now)) {
        track.told.seen = true;
        events.push(makeEvent(state, track, cam, now, "object", `${track.label} ${track.id}`, "info"));
      }
      if (track.hits >= 5 && motion && track.told.motion !== motion.character && allow(state, `${track.id}:motion:${motion.character}`, now)) {
        track.told.motion = motion.character;
        events.push(makeEvent(state, track, cam, now, "motion", `${track.label} ${track.id}: ${phrase(motion)}`, "info"));
      }
      if (track.activity && track.told.activity !== track.activity && allow(state, `${track.id}:activity:${track.activity}`, now)) {
        track.told.activity = track.activity;
        events.push(makeEvent(state, track, cam, now, "activity", `Человек ${track.id}: ${track.activity}`, "watch"));
      }
      if (track.category === "vessel" && track.closing >= 3 && motion && motion.character === "стоит") track.operation = "Швартовка";
      else if (track.category === "vessel" && motion && motion.character === "проходит" && track.hits >= 6 && track.closing < 2) track.operation = "Судно на ходу";
      else if (track.category === "freight" && track.moved && motion && motion.character === "стоит" && track.hits >= 6) track.operation = "Грузовая операция";
      if (track.operation && track.told.operation !== track.operation && allow(state, `${track.id}:operation:${track.operation}`, now)) {
        track.told.operation = track.operation;
        events.push(makeEvent(state, track, cam, now, "operation", `${track.operation}, ${track.label} ${track.id}`, "watch"));
      }
      const area = track.w * track.h;
      const closing = track.closing >= 4 && motion && motion.character === "приближается";
      const rushing = motion && motion.pace === "быстро" && motion.character !== "удаляется" && motion.character !== "стоит";
      if (track.category === "vessel" && area > 0.02 && track.hits >= 8 && (closing || rushing)) {
        track.maritime = "Сближение судна";
        if (track.told.maritime !== track.maritime && allow(state, `${track.id}:maritime`, now)) {
          track.told.maritime = track.maritime;
          events.push(makeEvent(state, track, cam, now, "maritime", `Сближение судна ${track.id}`, "alarm"));
        }
      }
      if ((track.category === "aerial" || track.category === "drone") && inSky(track) && track.hits >= 6) {
        track.aerial = track.category === "drone" ? "Беспилотник" : "Воздушный объект";
        if (!track.told.aerial && allow(state, `${track.id}:aerial`, now)) {
          track.told.aerial = true;
          events.push(makeEvent(state, track, cam, now, "aerial", `${track.aerial} ${track.id}`, "alarm"));
        }
      }
      const fastVessel = state.tracks.find((other) => other.category === "vessel" && other.motion && other.motion.speed >= 0.08);
      if (track.category === "person" && fastVessel && (iou(track, fastVessel) > 0.01 || near(track, fastVessel)) && allow(state, `${track.id}:miss`, now)) {
        state.anomaly = "Человек рядом с идущим судном";
        state.anomalyAt = now;
        events.push(makeEvent(state, track, cam, now, "anomaly", state.anomaly, "watch"));
      }
    }
    state.counts.push(objects.length);
    if (state.counts.length > 10) state.counts.shift();
    const mean = state.counts.reduce((sum, value) => sum + value, 0) / state.counts.length;
    if (objects.length >= 8 && objects.length >= mean + 5) state.busy += 1;
    else state.busy = 0;
    if (state.busy >= 3 && allow(state, "anomaly-count", now)) {
      state.anomaly = `Резкий рост объектов: ${objects.length}`;
      state.anomalyAt = now;
      events.push({
        id: `ev-${now}-anomaly-${state.seq}`,
        at: now,
        kind: "anomaly",
        title: state.anomaly,
        severity: "alarm",
        category: "",
        label: "",
        trackId: 0,
        cameraId: cam.id,
        cameraName: cam.name,
        vesselId: cam.vesselId || "",
        vesselName: cam.vesselName || "",
      });
    }
    if (state.anomaly && now - state.anomalyAt > 20000) state.anomaly = "";
    return { tracks: state.tracks.filter(confirmed).map(copyTrack), events, row: rowOf(state, now) };
  }

  function copyTrack(track) {
    const hot = Boolean(track.maritime || track.aerial);
    const caption = track.maritime || track.aerial || track.operation || track.activity
      || (track.motion ? phrase(track.motion) : "");
    return {
      id: track.id,
      category: track.category,
      label: track.label,
      x: track.x,
      y: track.y,
      w: track.w,
      h: track.h,
      trail: track.trail.map((point) => ({ x: point.x, y: point.y })),
      direction: track.motion ? track.motion.direction : "",
      caption,
      hot,
    };
  }

  function rowOf(state, now) {
    const tracks = state.tracks.filter((track) => confirmed(track) && now - track.seen < 1600);
    const classes = [];
    for (const track of tracks) {
      if (!classes.includes(track.label)) classes.push(track.label);
    }
    const conditions = [];
    for (const track of tracks) {
      if (track.maritime) conditions.push({ hot: true, text: `${track.maritime} ${track.id}` });
      if (track.aerial) conditions.push({ hot: true, text: `${track.aerial} ${track.id}` });
      if (track.operation) conditions.push({ hot: false, text: track.operation });
      if (track.activity) conditions.push({ hot: false, text: `Человек: ${track.activity}` });
    }
    if (state.anomaly) conditions.push({ hot: state.anomaly.startsWith("Резкий"), text: state.anomaly });
    const counts = {};
    for (const track of tracks) counts[track.label] = (counts[track.label] || 0) + 1;
    const summary = Object.entries(counts).map(([label, count]) => `${label} ${count}`).join(", ");
    const line = conditions.length ? conditions.map((item) => item.text).slice(0, 2).join(" · ") : summary;
    return {
      cameraId: state.id,
      vesselId: state.vesselId,
      vesselName: state.vesselName,
      detect: tracks.length,
      classes,
      motion: tracks.filter((track) => track.motion && track.motion.character !== "стоит").length,
      still: tracks.filter((track) => track.motion && track.motion.character === "стоит").length,
      activity: tracks.filter((track) => track.activity).length,
      operation: tracks.filter((track) => track.operation).length,
      maritime: tracks.filter((track) => track.maritime).length,
      aerial: tracks.filter((track) => track.aerial).length,
      anomaly: state.anomaly ? 1 : 0,
      conditions,
      line,
    };
  }

  function snapshot() {
    const now = Date.now();
    const rows = [];
    for (const state of cameras.values()) rows.push(rowOf(state, now));
    return rows;
  }

  function reset() {
    cameras.clear();
  }

  return { observe, snapshot, reset, phrase };
})();

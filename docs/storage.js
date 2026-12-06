/* BioVision storage + image helpers */
(function () {
  var DB_NAME = "biovision", STORE = "records";

  function openDB() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) return reject(new Error("no indexedDB"));
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        req.result.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function tx(mode, fn) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(STORE, mode);
        var out = fn(t.objectStore(STORE));
        t.oncomplete = function () { resolve(out && out.result); };
        t.onerror = function () { reject(t.error); };
        t.onabort = function () { reject(t.error); };
      });
    });
  }

  var LS_KEY = "biovision_records_v2";
  function lsAll() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || "[]"); } catch (e) { return []; }
  }

  window.BVStore = {
    // record = { time, mode, total, live, dead, manual, ... } (small image thumbnail is fine)
    add: function (record) {
      record.time = record.time || new Date().toISOString();
      return tx("readwrite", function (s) { return s.add(record); })
        .catch(function () {
          // fallback: localStorage without the heavy image
          var r = Object.assign({}, record); delete r.image; delete r.thumb;
          var all = lsAll(); all.push(r);
          localStorage.setItem(LS_KEY, JSON.stringify(all));
        });
    },
    all: function () {
      return tx("readonly", function (s) { return s.getAll(); })
        .then(function (rows) { return (rows || []).concat(lsAll()); })
        .catch(function () { return lsAll(); });
    },
    clear: function () {
      localStorage.removeItem(LS_KEY);
      return tx("readwrite", function (s) { return s.clear(); }).catch(function () {});
    }
  };

  // Small thumbnail so records stay light (use this instead of storing the full photo)
  window.bvThumb = function (canvas, maxW) {
    maxW = maxW || 400;
    var scale = Math.min(1, maxW / canvas.width);
    var c = document.createElement("canvas");
    c.width = Math.round(canvas.width * scale);
    c.height = Math.round(canvas.height * scale);
    c.getContext("2d").drawImage(canvas, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.7);
  };

  // Save a canvas as an image: share sheet on phones, download on desktop
  window.bvSaveImage = function (canvas, filename) {
    filename = filename || ("biovision-" + Date.now() + ".png");
    return new Promise(function (resolve) {
      canvas.toBlob(function (blob) {
        if (!blob) { alert("Could not create the image."); return resolve(false); }
        var file;
        try { file = new File([blob], filename, { type: blob.type || "image/png" }); } catch (e) {}

        if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
          navigator.share({ files: [file], title: "BioVision result" })
            .then(function () { resolve(true); })
            .catch(function (err) {
              if (err && err.name === "AbortError") return resolve(false); // user cancelled
              download(blob, filename); resolve(true);
            });
        } else {
          download(blob, filename); resolve(true);
        }
      }, "image/png");
    });
  };

  function download(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a);   // must be in the page for mobile browsers
    a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 1500);
  }
})();

  // Saves a file. On a phone this opens the Share sheet (Save to Files / Drive / WhatsApp);
  // on a computer it downloads normally.
    function saveBlob(blob, name, type) {
    function plainDownload() {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    }
    const file = new File([blob], name, { type: type });
    const isPhone = /Android|iPhone|iPad/i.test(navigator.userAgent);
    if (isPhone && navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: "BioVision" }).catch(function (err) {
        if (!err || err.name !== "AbortError") plainDownload();   // share failed: download normally
      });
      return;
    }
    plainDownload();
  }
    

  Report.download = function (canvas, filename) {
    canvas.toBlob(function (b) {
      saveBlob(b, filename || "biovision_report.png", "image/png");
    }, "image/png");
  };

  // Makes a real one-page PDF (the report image placed on an A4 page). No library needed.
  Report.printAsPdf = function (canvas) {
    canvas.toBlob(function (jb) {
      const fr = new FileReader();
      fr.onload = function () {
        const jpg = new Uint8Array(fr.result);
        const enc = new TextEncoder();
        const parts = [], off = [];
        let len = 0;
        function add(x) { const u = typeof x === "string" ? enc.encode(x) : x; parts.push(u); len += u.length; }
        const content = "q 595 0 0 842 0 0 cm /Im0 Do Q";
        add("%PDF-1.4\n");
        off[1] = len; add("1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n");
        off[2] = len; add("2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n");
        off[3] = len; add("3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</XObject<</Im0 4 0 R>>>>/Contents 5 0 R>>endobj\n");
        off[4] = len; add("4 0 obj<</Type/XObject/Subtype/Image/Width " + canvas.width + "/Height " + canvas.height +
          "/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length " + jpg.length + ">>stream\n");
        add(jpg); add("\nendstream\nendobj\n");
        off[5] = len; add("5 0 obj<</Length " + content.length + ">>stream\n" + content + "\nendstream\nendobj\n");
        const xref = len;
        let x = "xref\n0 6\n0000000000 65535 f \n";
        for (let i = 1; i <= 5; i++) x += String(off[i]).padStart(10, "0") + " 00000 n \n";
        add(x + "trailer<</Size 6/Root 1 0 R>>\nstartxref\n" + xref + "\n%%EOF");
        saveBlob(new Blob(parts, { type: "application/pdf" }), "biovision_report.pdf", "application/pdf");
      };
      fr.readAsArrayBuffer(jb);
    }, "image/jpeg", 0.92);
  };

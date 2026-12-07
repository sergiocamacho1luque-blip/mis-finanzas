/* Convierte números dichos en palabras (español) a cifras dentro de un texto.
   "treinta y cinco mil" -> "35000", "dos millones quinientos mil" -> "2500000",
   "veinte lucas" -> "20000", "un millón y medio" -> "1500000", "quince dólares" -> "15 dólares".
   Deja quietas palabras sueltas como "un taxi" o "dos noches" (valor < 10 sin unidad). */
(function (root) {
  const strip = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const V = { cero: 0, un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9,
    diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19,
    veinte: 20, veintiun: 21, veintiuno: 21, veintiuna: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25,
    veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60,
    setenta: 70, ochenta: 80, noventa: 90, cien: 100, ciento: 100, doscientos: 200, doscientas: 200, trescientos: 300, trescientas: 300,
    cuatrocientos: 400, cuatrocientas: 400, quinientos: 500, quinientas: 500, seiscientos: 600, seiscientas: 600,
    setecientos: 700, setecientas: 700, ochocientos: 800, ochocientas: 800, novecientos: 900, novecientas: 900 };
  const MIL = new Set(['mil', 'luca', 'lucas', 'k']);
  const MILLON = new Set(['millon', 'millones', 'palo', 'palos']);
  const UNIT = /^(pesos?|dolares?|usd|euros?|eur|soles?|reales?|libras?|lucas?|barras?)$/;
  // formas de escribir montos en Colombia: 3'500.000 · 1 200 000 · 35 900 · 1.5 millones · 2,5 palos · 1.5 mil
  function normAmounts(s) {
    return String(s || '')
      .replace(/(\d{1,3})\s*['’´`]\s*(\d{3})(?:[.,](\d{3}))?(?![\d])/g, (m, a, b, c) => a + b + (c || '000'))
      .replace(/(^|[^\d.,])(\d{1,3})((?:\s\d{3})+)(?![\d.,])/g, (m, p, a, b) => p + a + b.replace(/\s/g, ''))
      .replace(/(\d+)[.,](\d{1,2})\s*(millones|mill[oó]n|palos?)\b/gi, (m, a, b) => String(Math.round(parseFloat(a + '.' + b) * 1e6)))
      .replace(/(\d+)[.,](\d)\s*(mil|lucas?)\b/gi, (m, a, b) => String(Math.round(parseFloat(a + '.' + b) * 1e3)));
  }
  function wordsToNumbers(text) {
    const toks = normAmounts(text).split(/(\s+)/);
    const out = [];
    let i = 0;
    while (i < toks.length) {
      const t = toks[i];
      const core = strip(t).replace(/^[^\wñ]+|[^\wñ]+$/g, '');
      const isNum = (c) => c in V || /^\d+$/.test(c) || MIL.has(c) || MILLON.has(c) || c === 'medio';
      if (!core || !isNum(core) || core === 'medio' && !(i + 2 < toks.length && MILLON.has(strip(toks[i + 2]).replace(/[^\wñ]/g, '')))) { out.push(t); i++; continue; }
      // acumular una secuencia de número
      let total = 0, cur = 0, j = i, used = 0, hasMult = false, lastIdx = i, lastMillon = false, trail = '';
      while (j < toks.length) {
        if (/^\s+$/.test(toks[j])) { j++; continue; }
        const raw = toks[j], c = strip(raw).replace(/^[^\wñ]+|[^\wñ]+$/g, '');
        if (c === 'y' && used) {
          // "treinta y cinco", "un millón y medio"
          let k = j + 1; while (k < toks.length && /^\s+$/.test(toks[k])) k++;
          const n = k < toks.length ? strip(toks[k]).replace(/^[^\wñ]+|[^\wñ]+$/g, '') : '';
          if (n in V || n === 'medio') { j = k; continue; }
          break;
        }
        if (c === 'medio') { if (lastMillon && used) { total += 500000; } else { let k = j + 1; while (k < toks.length && /^\s+$/.test(toks[k])) k++; const n = k < toks.length ? strip(toks[k]).replace(/[^\wñ]/g, '') : ''; if (MILLON.has(n)) { total += 500000; j = k; } else break; } hasMult = true; used++; lastIdx = j; trail = raw.match(/[^\wñáéíóú]+$/i)?.[0] || ''; j++; if (/[,.;:!?]$/.test(raw)) break; continue; }
        if (c in V) { cur += V[c]; lastMillon = false; }
        else if (/^\d+$/.test(c) && !/[.,]\d/.test(raw)) { cur += parseInt(c, 10); lastMillon = false; }
        else if (MIL.has(c) && used) { total += (cur || 1) * 1000; cur = 0; hasMult = true; lastMillon = false; }
        else if (MIL.has(c) && !used && c === 'mil') { total += 1000; hasMult = true; }
        else if (MILLON.has(c)) { total += (cur || 1) * 1e6; cur = 0; hasMult = true; lastMillon = true; }
        else break;
        used++; lastIdx = j; trail = raw.match(/[^\wñáéíóú]+$/i)?.[0] || ''; j++;
        if (/[,.;:!?]$/.test(raw)) break; // la puntuación corta el número
      }
      const value = total + cur;
      // ¿viene una unidad después? (pesos, dólares, lucas…)
      let k = lastIdx + 1; while (k < toks.length && /^\s+$/.test(toks[k])) k++;
      const nextC = k < toks.length ? strip(toks[k]).replace(/^[^\wñ]+|[^\wñ]+$/g, '') : '';
      const onlyDigits = toks.slice(i, lastIdx + 1).every((x) => /^\s*$/.test(x) || /^\d+[^\w]*$/.test(x));
      if (!used || onlyDigits || (!hasMult && value < 10 && !UNIT.test(nextC))) { out.push(t); i++; continue; }
      out.push(String(value) + trail);
      i = lastIdx + 1;
    }
    return out.join('');
  }
  root.FIN_NUM = { wordsToNumbers, normAmounts };
  if (typeof module !== 'undefined') module.exports = { wordsToNumbers, normAmounts };
})(typeof window !== 'undefined' ? window : globalThis);

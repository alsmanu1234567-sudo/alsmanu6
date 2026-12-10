// [ZIP-LITE] إنشاء وقراءة ملفات ZIP بلا أي اعتمادية خارجية (store/deflate).
import { deflateRawSync, inflateRawSync } from "node:zlib";

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function dosDateTime(date = new Date()) {
  const time = ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | ((date.getSeconds() / 2) & 31);
  const day = (((date.getFullYear() - 1980) & 127) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31);
  return { time, day };
}

/** يبني ملف ZIP من قائمة {name, data(Buffer)} */
export function createZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const { time, day } = dosDateTime();
  for (const entry of entries) {
    const name = Buffer.from(String(entry.name).replace(/\\/g, "/"), "utf8");
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? "");
    const compressed = deflateRawSync(raw, { level: 9 });
    const useStore = compressed.length >= raw.length;
    const body = useStore ? raw : compressed;
    const method = useStore ? 0 : 8;
    const sum = crc(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    // [v8.97.8] كانت هذه الحقول أصفاراً (extra/comment/disk/attrs) — بعض أدوات
    // فكّ الضغط ترفض الأرشيف حين تكون غير متسقة. نكتبها صراحةً.
    central.writeUInt16LE(0, 30);            // extra length
    central.writeUInt16LE(0, 32);            // comment length
    central.writeUInt16LE(0, 34);            // disk number start
    central.writeUInt16LE(0, 36);            // internal attributes
    central.writeUInt32LE(0, 38);            // external attributes
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + body.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

/** يقرأ ZIP ويعيد [{name, data}] */
export function readZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error("ملف مضغوط غير صالح");
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("لم يُعثر على فهرس الملف المضغوط");
  const count = buf.readUInt16LE(eocd + 10);
  let ptr = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) throw new Error("فهرس الملف المضغوط تالف");
    const method = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOffset = buf.readUInt32LE(ptr + 42);
    const name = buf.toString("utf8", ptr + 46, ptr + 46 + nameLen);
    if (localOffset + 30 > buf.length) throw new Error("بيانات الملف المضغوط تالفة");
    // [v8.97.8] كان التلف في **اسم** الملف يمرّ بصمت: البيانات سليمة والاسم خرِب،
    // فتُكتب جلسة باسم ملف مشوّه ويضيع الملف الأصلي ⇒ «الجلسة م بتجي».
    if (name.includes("\u0000") || !name || /^\/|(^|\/)\.\.(\/|$)/.test(name)) {
      throw new Error(`اسم ملف غير صالح داخل الأرشيف: ${JSON.stringify(name.slice(0, 40))}`);
    }
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`رأس محلي تالف في ${name}`);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const localName = buf.toString("utf8", localOffset + 30, localOffset + 30 + localNameLen);
    if (localName !== name) throw new Error(`اسم غير متطابق (فهرس/رأس) في ${name} — الأرشيف تالف`);
    const localMethod = buf.readUInt16LE(localOffset + 8);
    const localCrc = buf.readUInt32LE(localOffset + 14);
    const localComp = buf.readUInt32LE(localOffset + 18);
    const localRaw = buf.readUInt32LE(localOffset + 22);
    if (localMethod !== method || localCrc !== buf.readUInt32LE(ptr + 16) || localComp !== compSize) {
      throw new Error(`فهرس ورأس غير متسقين في ${name} — الأرشيف تالف`);
    }
    if (localRaw !== buf.readUInt32LE(ptr + 24)) throw new Error(`حجم غير متسقين في ${name} — الأرشيف تالف`);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const chunk = buf.subarray(dataStart, dataStart + compSize);
    if (dataStart + compSize > buf.length) throw new Error(`بيانات مقطوعة في ${name}`);
    let data;
    if (method === 0) data = Buffer.from(chunk);
    else if (method === 8) data = inflateRawSync(chunk);
    else throw new Error("طريقة ضغط غير مدعومة");
    // [v8.97.8] 🎯 فحص CRC — كان غائباً تماماً:
    // أرشيف تالف (نقل مقطوع، رفع ناقص) كان **يُقبل بصمت** فتُكتب جلسة فاسدة
    // ويحذف البوت الجلسة السليمة قبلها ⇒ «الجلسة م بتجي» وخسارة الربط.
    const expectedCrc = buf.readUInt32LE(ptr + 16);
    const expectedSize = buf.readUInt32LE(ptr + 24);
    if (data.length !== expectedSize) throw new Error(`حجم غير مطابق في ${name}: ${data.length} ≠ ${expectedSize}`);
    if (crc(data) !== expectedCrc) throw new Error(`بصمة CRC غير مطابقة في ${name} — الأرشيف تالف`);
    out.push({ name, data });
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}


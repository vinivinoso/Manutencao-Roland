const http = require("http");
const fs = require("fs");
const crypto = require("crypto");
const { Pool } = require("pg");

const { DATABASE_URL, APP_PASSWORD, PORT = 3000 } = process.env;
const pool = new Pool({ connectionString: DATABASE_URL });
const pagina = fs.readFileSync(__dirname + "/public/index.html");
let pronto;
const preparar = () => pronto ||= pool.query(`
  CREATE TABLE IF NOT EXISTS registros (id text PRIMARY KEY, dados jsonb NOT NULL, criado timestamptz DEFAULT now());
  CREATE TABLE IF NOT EXISTS fotos (id text PRIMARY KEY, imagem bytea NOT NULL);
`).catch(e => { pronto = null; throw e; });

const hash = s => crypto.createHash("sha256").update(s).digest();
function autorizado(req) {
  const [, b64 = ""] = (req.headers.authorization || "").split(" ");
  const texto = Buffer.from(b64, "base64").toString();
  const senha = texto.slice(texto.indexOf(":") + 1);
  return !!APP_PASSWORD && crypto.timingSafeEqual(hash(senha), hash(APP_PASSWORD));
}
async function corpo(req, max) {
  const partes = []; let n = 0;
  for await (const p of req) { n += p.length; if (n > max) throw new Error("grande"); partes.push(p); }
  return Buffer.concat(partes);
}

http.createServer(async (req, res) => {
  const enviar = (status, dado = "", tipo = "application/json") => {
    res.writeHead(status, { "Content-Type": tipo, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
    res.end(dado);
  };
  try {
    if (!autorizado(req)) {
      res.writeHead(401, { "WWW-Authenticate": 'Basic realm="Manutencao Roland", charset="UTF-8"' });
      return res.end("Acesso restrito");
    }
    const url = req.url.split("?")[0];
    if (req.method === "GET" && url === "/") return enviar(200, pagina, "text/html; charset=utf-8");
    if (req.method !== "GET" && req.headers["x-app"] !== "1") return enviar(403);
    await preparar();
    const [, a, b, id] = url.split("/");
    if (req.method === "GET" && url === "/api/registros")
      return enviar(200, JSON.stringify((await pool.query("SELECT id, dados FROM registros ORDER BY criado DESC")).rows));
    if (a === "api" && b === "registros" && id) {
      if (req.method === "PUT") {
        const dados = JSON.parse(await corpo(req, 100000));
        await pool.query("INSERT INTO registros (id, dados) VALUES ($1, $2)", [id, dados]);
        return enviar(200, "{}");
      }
      if (req.method === "DELETE") {
        const r = await pool.query("DELETE FROM registros WHERE id = $1 RETURNING dados->>'img' AS img", [id]);
        if (r.rows[0]?.img) await pool.query("DELETE FROM fotos WHERE id = $1", [r.rows[0].img]);
        return enviar(200, "{}");
      }
    }
    if (req.method === "POST" && url === "/api/fotos") {
      const novo = crypto.randomUUID();
      await pool.query("INSERT INTO fotos VALUES ($1, $2)", [novo, await corpo(req, 5e6)]);
      return enviar(200, JSON.stringify({ id: novo }));
    }
    if (req.method === "GET" && a === "_blob") {
      const r = await pool.query("SELECT imagem FROM fotos WHERE id = $1", [b]);
      return r.rows[0] ? enviar(200, r.rows[0].imagem, "image/jpeg") : enviar(404);
    }
    enviar(404);
  } catch (e) {
    console.error(e.message);
    if (!res.headersSent) enviar(500);
  }
}).listen(PORT, "0.0.0.0");

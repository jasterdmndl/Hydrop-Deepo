import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createPgliteDatabase, type Database } from "../src/db/database.js";

describe("Express /showcase landing integration", () => {
  let tempRoot: string;
  let db: Database;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "hydrop-showcase-"));
    const webDistDir = path.join(tempRoot, "web-dist");
    const landingDistDir = path.join(tempRoot, "landing-dist");
    mkdirSync(webDistDir, { recursive: true });
    mkdirSync(landingDistDir, { recursive: true });
    writeFileSync(path.join(webDistDir, "index.html"), "<html><body>WEB_APP</body></html>");
    writeFileSync(path.join(landingDistDir, "index.html"), "<html><body>SHOWCASE_3D</body></html>");

    db = await createPgliteDatabase();
    app = createApp({ db, webDistDir, landingDistDir });
  });

  afterAll(async () => {
    await db.close();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("redirects /showcase without trailing slash to /showcase/", async () => {
    const res = await request(app).get("/showcase");
    expect(res.status).toBe(301);
    expect(res.headers.location).toBe("/showcase/");
  });

  it("preserves query parameters when redirecting /showcase?utm=1", async () => {
    const res = await request(app).get("/showcase?utm=1");
    expect(res.status).toBe(301);
    expect(res.headers.location).toBe("/showcase/?utm=1");
  });

  it("serves the 3D showcase HTML directly at /showcase/ and /showcase/?fbclid=123", async () => {
    const clean = await request(app).get("/showcase/");
    expect(clean.status).toBe(200);
    expect(clean.text).toContain("SHOWCASE_3D");

    const withQuery = await request(app).get("/showcase/?fbclid=123");
    expect(withQuery.status).toBe(200);
    expect(withQuery.text).toContain("SHOWCASE_3D");
  });

  it("keeps the Management System app as the root page /", async () => {
    const res = await request(app).get("/");
    expect(res.status).toBe(200);
    expect(res.text).toContain("WEB_APP");
  });
});

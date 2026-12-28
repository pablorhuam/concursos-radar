import { describe, expect, it } from "vitest";
import { isAllowedUrl } from "../../src/core/allowlist.js";

describe("isAllowedUrl", () => {
  it.each([
    "https://www.gov.br/x",
    "https://gov.br/x",
    "https://concursos.sp.gov.br/edital",
    "https://www.tjsp.jus.br/",
    "https://www.camara.leg.br/",
    "https://www.mpsp.mp.br/",
    "https://www.defensoria.sp.def.br/",
    "https://www.unicamp.edu.br/",
    "https://www.cebraspe.org.br/concursos",
    "https://www.fgv.br/",
    "https://www.fcc.org.br/",
    "https://www.vunesp.com.br/",
    "https://www.ibfc.org.br/",
    "https://www.idecan.org.br/",
    "https://www.institutoaocp.org.br/",
    "https://www.consulplan.net/",
    "https://WWW.GOV.BR./x",
  ])("accepts %s", (u) => expect(isAllowedUrl(u)).toBe(true));

  it.each([
    ["lookalike suffix", "https://gov.br.evil.com/x"],
    ["lookalike prefix", "https://evilgov.br/x"],
    ["lookalike banca", "https://fgv.br.evil.com/"],
    ["banca suffix trick", "https://notfgv.br/"],
    ["http", "http://www.gov.br/x"],
    ["userinfo", "https://user:pw@www.gov.br/x"],
    ["userinfo trick", "https://www.gov.br@evil.com/x"],
    ["backslash trick", "https://evil.com\\@www.gov.br/x"],
    ["ipv4", "https://127.0.0.1/x"],
    ["ipv4 decimal form", "https://2130706433/x"],
    ["ipv6", "https://[::1]/x"],
    ["explicit port", "https://www.gov.br:8443/x"],
    ["javascript scheme", "javascript:alert(1)"],
    ["data scheme", "data:text/html,<script>1</script>"],
    ["not a url", "www.gov.br"],
    ["empty", ""],
    ["other tld", "https://example.com/gov.br"],
  ])("rejects %s", (_n, u) => expect(isAllowedUrl(u)).toBe(false));
});

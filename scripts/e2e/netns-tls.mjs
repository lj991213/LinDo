import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function fixtureTls() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),"lindo-tls-"));
  try {
    const key = path.join(temp,"key.pem");
    const cert = execFileSync("openssl", ["req","-x509","-newkey","rsa:2048","-nodes","-days","1",
      "-subj","/CN=localhost","-keyout",key], {stdio:["ignore","pipe","ignore"]});
    const spki = new X509Certificate(cert).publicKey.export({type:"spki",format:"der"});
    return {tls:{cert,key:fs.readFileSync(key)}, pin:createHash("sha256").update(spki).digest("base64")};
  } finally { fs.rmSync(temp,{recursive:true,force:true}); }
}

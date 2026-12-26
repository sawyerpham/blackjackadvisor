import path from 'node:path';
import fs from 'node:fs';

export function windowsPublisher(run, thumbprint) {
  if (!thumbprint) return null;
  if (!/^[0-9a-f]{40}$/i.test(thumbprint)) throw new Error('BJ_CERT_THUMBPRINT must identify a certificate in the Windows certificate store.');
  const timestampUrl = 'http://timestamp.digicert.com';
  const verify = file => run('signtool.exe',['verify','/pa','/v',file]);
  return {
    config:{certificateThumbprint:thumbprint,digestAlgorithm:'sha256',timestampUrl,tsp:true},
    sign(file) {
      run('signtool.exe',['sign','/sha1',thumbprint,'/fd','SHA256','/tr',timestampUrl,'/td','SHA256',file]);
      verify(file);
    },
    verify,
  };
}

/** Sign nested browser binaries before their containers and submit the final bundle using an existing Keychain profile. */
export function applePublisher(run, identity, profile) {
  if (!identity && !profile) return null;
  if (!identity?.startsWith('Developer ID Application: ') || !profile) {
    throw new Error('Configure both BJ_APPLE_IDENTITY and BJ_NOTARY_PROFILE for distribution.');
  }
  function sign(file, entitlements) {
    run('codesign',['--force','--options','runtime','--timestamp','--sign',identity,
      ...(entitlements ? ['--entitlements',entitlements] : []),file]);
  }
  return {
    prepare(bridge) {
      const chrome = path.join(bridge,'runtime/Google Chrome for Testing.app');
      const files = fs.readdirSync(chrome,{recursive:true}).map(file=>path.join(chrome,file))
        .sort((a,b)=>b.split(path.sep).length-a.split(path.sep).length);
      for (const file of files) {
        const stat = fs.lstatSync(file);
        if (stat.isSymbolicLink()) continue;
        if (stat.isDirectory() && /\.(app|framework|xpc)$/.test(file)) {
          sign(file,file.endsWith('(Renderer).app') ? 'macos/renderer.plist' : null);
        } else if (stat.isFile() && (file.endsWith('.dylib') ||
            (path.basename(path.dirname(file))==='Helpers' && stat.mode & 0o111))) sign(file);
      }
      sign(chrome);
      sign(path.join(bridge,'auto-stop'));
    },
    notarize(app,stage) {
      sign(app);
      run('codesign',['--verify','--strict','--deep',app]);
      const zip = path.join(stage,'submission.zip');
      try {
        run('ditto',['-c','-k','--keepParent',app,zip]);
        run('xcrun',['notarytool','submit',zip,'--keychain-profile',profile,'--wait']);
        run('xcrun',['stapler','staple',app]);
        run('xcrun',['stapler','validate',app]);
        run('spctl',['--assess','--type','execute',app]);
      } finally { fs.rmSync(zip,{force:true}); }
    },
  };
}

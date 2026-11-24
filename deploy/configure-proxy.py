import pathlib,subprocess,shutil,datetime,json
def run(args):return subprocess.run(args,check=True,text=True,capture_output=True).stdout
run(['curl','--fail','--silent','http://127.0.0.1:3101/wordtrail/api/health'])
backup=pathlib.Path('/var/backups/wordtrail/proxy-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
backup.mkdir(mode=0o700,parents=True)
caddy=pathlib.Path('/etc/caddy/Caddyfile');shutil.copy2(caddy,backup/'Caddyfile')
nginx=pathlib.Path('/etc/nginx/sites-available/wordtrail');enabled=pathlib.Path('/etc/nginx/sites-enabled/wordtrail')
before=caddy.read_text();begin='    # BEGIN WORDTRAIL\n';end='    # END WORDTRAIL\n'
block='''    # BEGIN WORDTRAIL
    redir /wordtrail /wordtrail/ 308
    handle /wordtrail/api/* {
        reverse_proxy 127.0.0.1:3101 {
            header_up X-Real-IP {remote_host}
        }
    }
    handle_path /wordtrail/* {
        reverse_proxy 127.0.0.1:8091
    }
    # END WORDTRAIL
'''
if begin in before:
 start=before.index(begin);finish=before.index(end,start)+len(end);updated=before[:start]+block+before[finish:]
else:
 anchor='    handle /quiz/api/* {'
 if before.count(anchor)!=1:raise RuntimeError('Expected Caddy insertion point was not found exactly once')
 updated=before.replace(anchor,block+anchor,1)
old_nginx=nginx.read_bytes() if nginx.exists() else None
new_nginx='''server {
    listen 127.0.0.1:8091;
    server_name _;
    root /var/www/wordtrail;
    index index.html;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy same-origin always;
    location = /manifest.webmanifest { default_type application/manifest+json; add_header Cache-Control "no-cache"; }
    location = /sw.js { add_header Cache-Control "no-cache"; }
    location = /release.json { add_header Cache-Control "no-store"; }
    location = /SHA256SUMS { return 404; }
    location / { try_files $uri $uri/ =404; add_header Cache-Control "no-cache"; }
}
'''
was_enabled=enabled.exists()
try:
 nginx.write_text(new_nginx)
 if not was_enabled:enabled.symlink_to(nginx)
 caddy.write_text(updated)
 run(['nginx','-t']);run(['caddy','validate','--config','/etc/caddy/Caddyfile','--adapter','caddyfile'])
 run(['systemctl','reload','nginx']);run(['systemctl','reload','caddy'])
except:
 caddy.write_text(before)
 if old_nginx is not None:nginx.write_bytes(old_nginx)
 else:nginx.unlink(missing_ok=True)
 if not was_enabled:enabled.unlink(missing_ok=True)
 subprocess.run(['systemctl','reload','nginx'],capture_output=True);subprocess.run(['systemctl','reload','caddy'],capture_output=True)
 raise
print(json.dumps({'proxy':'configured','backup':str(backup),'wordtrailHealth':json.loads(run(['curl','--fail','--silent','http://127.0.0.1:3101/wordtrail/api/health'])),'quizHealth':json.loads(run(['curl','--fail','--silent','http://127.0.0.1:3100/quiz/api/v1/health'])),'quizPid':run(['systemctl','show','zhixu-api','-p','MainPID','--value']).strip()}))

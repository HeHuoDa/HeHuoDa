# The API prefix is never handled by the SPA fallback.
absolute_redirect off;
location = /api { return 404; }
location = /_health { access_log off; return 200 "ok\n"; }
location ^~ /api/ {
    resolver 127.0.0.11 valid=5s ipv6=off;
    set $api_upstream http://api:3001;
    proxy_pass $api_upstream;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_connect_timeout 5s;
    proxy_read_timeout 30s;
    proxy_send_timeout 30s;
    add_header Cache-Control "no-store" always;
}

# Production documentation is disabled in the API as well.
location = /docs { return 404; }
location /docs/ { return 404; }
location = /docs-json { return 404; }
location ~ /\. { return 404; }
location = /index.html { add_header Cache-Control "no-store" always; }
location = /admin { return 308 /admin/$is_args$args; }
location = /admin/index.html { add_header Cache-Control "no-store" always; }
location ~* "^/(?:assets|static|admin/assets)/.*[.-][a-z0-9_-]{8}\.(?:js|css|woff2?|png|jpe?g|webp|svg)$" {
    try_files $uri =404;
    add_header Cache-Control "public, max-age=31536000, immutable";
}
location /assets/ { try_files $uri =404; }
location /static/ { try_files $uri =404; }
location /admin/assets/ { try_files $uri =404; }
location ~* ^/admin/.*\.html$ {
    try_files $uri =404;
    add_header Cache-Control "no-store" always;
}
location ~* \.(?:js|mjs|css|map|json|png|jpe?g|gif|svg|ico|woff2?|ttf|webp|avif|txt|xml|html)$ {
    try_files $uri =404;
    add_header Cache-Control "no-cache";
}
location /admin/ { try_files $uri /admin/index.html; }
location / { try_files $uri $uri/ /index.html; }

# nginx 1.29.3+ for add_header_inherit (nginx.conf); the nginx -t step fails the build on anything older.
FROM nginx:1.31.10-alpine@sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae

COPY nginx.conf /etc/nginx/conf.d/default.conf
RUN nginx -t
COPY dist/ /usr/share/nginx/html/
COPY manifest.prod.xml /usr/share/nginx/html/manifest.xml
COPY manifest.outlook.prod.xml /usr/share/nginx/html/manifest-outlook.xml

EXPOSE 8080

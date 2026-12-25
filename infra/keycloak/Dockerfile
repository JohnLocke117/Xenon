FROM quay.io/keycloak/keycloak:26.8.0

WORKDIR /opt/keycloak/themes/xenon/login
COPY --chown=1000:0 infra/keycloak/xenon-login/theme.properties infra/keycloak/xenon-login/footer.ftl ./
COPY --chown=1000:0 infra/keycloak/xenon-login/messages/ messages/
COPY --chown=1000:0 infra/keycloak/xenon-login/resources/ resources/xenon/
COPY --chown=1000:0 web/src/app/theme.css resources/css/xenon-tokens.css
COPY --chown=1000:0 web/assets/fonts/ resources/fonts/
COPY --chown=1000:0 web/assets/images/ resources/images/
WORKDIR /opt/keycloak

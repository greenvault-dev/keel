# The image-smoke fixture: a small image whose smoke target runs the fixture script's test.
FROM busybox:1.37.0@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec AS base
WORKDIR /fixture
COPY scripts/ ./scripts/

FROM base AS smoke
USER 65534:65534
ENTRYPOINT ["/bin/sh", "-c"]
CMD ["test -x /fixture/scripts/tag-version.sh && echo smoke image ok"]

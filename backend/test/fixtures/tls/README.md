Self-signed certificates made only for the tests in `certificate.test.js`.
They are not trusted by anything and must never be used on a real server.

- `cert.pem` / `key.pem`: CN=docysign.test, names docysign.test, localhost and 127.0.0.1, valid until 2126.
- `cert.pfx`: the same certificate and key, password `test-pfx-pass`.
- `second-cert.pem` / `second-key.pem`: CN=second.docysign.test, for replacing the first.
- `other-key.pem`: a key that does not match `cert.pem`.
- `expired-cert.pem` / `expired-key.pem`: expired on 1 January 2021.

Made with OpenSSL, for example:

    openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 36500 \
      -subj "/CN=docysign.test/O=DocySign Tests" \
      -addext "subjectAltName=DNS:docysign.test,DNS:localhost,IP:127.0.0.1"
    openssl pkcs12 -export -in cert.pem -inkey key.pem -out cert.pfx -passout pass:test-pfx-pass

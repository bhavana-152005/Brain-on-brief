#!/usr/bin/env python3
"""Generate local Web Push VAPID keys for Second Brain."""

import base64
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec


ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"


def main():
    DATA_DIR.mkdir(exist_ok=True)
    private_key = ec.generate_private_key(ec.SECP256R1())
    private_pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    public_bytes = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.X962,
        format=serialization.PublicFormat.UncompressedPoint,
    )
    public_key = base64.urlsafe_b64encode(public_bytes).rstrip(b"=").decode("ascii")
    (DATA_DIR / "vapid_private.pem").write_bytes(private_pem)
    (DATA_DIR / "vapid_public.txt").write_text(public_key + "\n", encoding="ascii")
    print("VAPID keys saved under data/. Keep the private key secret.")
    print(f"Public key: {public_key}")


if __name__ == "__main__":
    main()

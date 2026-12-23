package push

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
)

const (
	saltLen    = 16
	secretLen  = 16
	recordSize = 4096
	// maxText is the most a push service must take, 4096 bytes with all that
	// is around the text (RFC 8291, 4).
	maxText = recordSize - saltLen - 4 - 1 - 65 - 1 - 16
)

var b64 = base64.RawURLEncoding

// receiver is what a browser gives so that only it can read a message.
type receiver struct {
	key    *ecdh.PublicKey
	secret []byte
}

func parseReceiver(key, secret string) (receiver, error) {
	k, err := b64.DecodeString(key)
	if err != nil {
		return receiver{}, errors.New("invalid key")
	}
	pub, err := ecdh.P256().NewPublicKey(k) // only a point on the curve
	if err != nil {
		return receiver{}, errors.New("invalid key")
	}
	s, err := b64.DecodeString(secret)
	if err != nil || len(s) != secretLen {
		return receiver{}, errors.New("invalid secret")
	}
	return receiver{pub, s}, nil
}

// seal encrypts text for to, with a key and a salt of its own each time.
func seal(text []byte, to receiver) ([]byte, error) {
	own, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	var salt [saltLen]byte
	_, _ = rand.Read(salt[:]) // never fails
	return sealWith(text, to, own, salt[:])
}

// sealWith is RFC 8291: one record of the content coding aes128gcm (RFC 8188)
// with a key both sides can work out.
func sealWith(text []byte, to receiver, own *ecdh.PrivateKey, salt []byte) ([]byte, error) {
	if len(text) > maxText {
		return nil, errors.New("the message is too long")
	}
	shared, err := own.ECDH(to.key)
	if err != nil {
		return nil, err
	}
	mine := own.PublicKey().Bytes()
	ikm, err := hkdf.Key(sha256.New, shared, to.secret, "WebPush: info\x00"+string(to.key.Bytes())+string(mine), 32)
	if err != nil {
		return nil, err
	}
	key, err := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: aes128gcm\x00", 16)
	if err != nil {
		return nil, err
	}
	nonce, err := hkdf.Key(sha256.New, ikm, salt, "Content-Encoding: nonce\x00", 12)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	out := append(make([]byte, 0, recordSize), salt...)
	out = binary.BigEndian.AppendUint32(out, recordSize)
	out = append(out, byte(len(mine)))
	out = append(out, mine...)
	const last = 2 // ends the text of the last record
	return gcm.Seal(out, nonce, append(append([]byte{}, text...), last), nil), nil
}

package backup

import (
	"bytes"
	"encoding/json"
)

// alertPreset is the kind of the documents with what a new alert begins with.
// The address of a webhook in one is kept back like those of the alerts.
const alertPreset = "alert_preset"

// leftOut marks one whose address is not in the file.
const leftOut = "webhookLeftOut"

type fields = map[string]json.RawMessage

func fieldsOf(raw json.RawMessage) fields {
	var f fields
	if json.Unmarshal(raw, &f) != nil {
		return nil
	}
	return f
}

// webhookOf is the address in a preset, "" for none.
func webhookOf(preset json.RawMessage) string {
	var at string
	_ = json.Unmarshal(fieldsOf(fieldsOf(fieldsOf(preset)["notify"])["webhook"])["url"], &at)
	return at
}

// setWebhook is preset with another webhook, or without one, and with or
// without the mark. What cannot be read has no address either: it is nothing
// a page would take for a preset.
func setWebhook(preset, webhook json.RawMessage, mark bool) json.RawMessage {
	all := fieldsOf(preset)
	notify := fieldsOf(all["notify"])
	if notify == nil {
		notify = fields{}
	}
	delete(notify, "webhook")
	if webhook != nil {
		notify["webhook"] = webhook
	}
	delete(all, leftOut)
	if mark {
		all[leftOut] = json.RawMessage("true")
	}
	var err error
	if all["notify"], err = encode(notify); err != nil {
		return json.RawMessage("{}")
	}
	out, err := encode(all)
	if err != nil {
		return json.RawMessage("{}")
	}
	return out
}

func withoutWebhook(preset json.RawMessage) json.RawMessage {
	all := fieldsOf(preset)
	if all == nil {
		return json.RawMessage("{}")
	}
	if fieldsOf(all["notify"])["webhook"] == nil {
		return preset
	}
	return setWebhook(preset, nil, true)
}

// withWebhook gives a preset whose address was left out the one it has here.
func (k *Keeper) withWebhook(d document) document {
	all := fieldsOf(d.Data)
	if all[leftOut] == nil {
		return d
	}
	var webhook json.RawMessage
	if cur, err := k.Docs.Get(d.Kind, d.ID); err == nil {
		if bytes.Equal(withoutWebhook(cur.Data), d.Data) {
			d.Data = cur.Data
			return d
		}
		webhook = fieldsOf(fieldsOf(cur.Data)["notify"])["webhook"]
	}
	d.Data = setWebhook(d.Data, webhook, false)
	return d
}

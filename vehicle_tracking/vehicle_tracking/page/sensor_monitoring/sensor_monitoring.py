import frappe
import requests
from frappe import _
import json
from vehicle_tracking.vehicle_tracking.apis.common_utils import login, update_session_id

# Function for fetching the available sensors details in a particular vehicle unit and update the sensor details in the doctype child table
@frappe.whitelist()
def get_sensor_details():
    try:

        sid,gis_id = login()
        params = {
            "spec": {
                "itemsType": "avl_unit",
                "propName": "sys_name",
                "propValueMask": "*",
                "sortType": "sys_name"
            },
            "force": 1,
            "flags": 4097,
            "from": 0,
            "to": 0
        }
        url = f"https://hst-api.wialon.com/wialon/ajax.html?svc=core/search_items&params={frappe.as_json(params)}&sid={sid}"
        res = requests.post(url)
        data = res.json().get("items",[])
        req = data[:31]
        for d in req:
            doc = frappe.get_doc("Vehicle", d["nm"])
            if doc and "sens" in d:
                ins_data = None  # initialize by default
                for k, v in d["sens"].items():
                    # print(v)
                    for row in doc.custom_sensors:
                        if row.id == v['id']:
                            row.set("mode", v['m'])
                            if v['t'] == 'custom':
                                data = json.loads(v["c"])
                                ci = data.get("ci", {})
                                ins_data = {int(ki): vi["t"] for ki, vi in ci.items()}
                                row.set("custom_json",ins_data)
                            
                doc.save(ignore_permissions=True)

            # print(f"====>>>> Sensor details Inserted : {d['nm']}")
    except Exception as e:
        frappe.log_error(frappe.get_traceback(), f"Error in get sensor details Function, {e}")

@frappe.whitelist()
def get_sensor_names(vehicle):
    try:
        doc = frappe.get_doc("Vehicle", vehicle)
        return [row.sensor_name for row in doc.custom_sensors]

    except Exception as e:
        frappe.log_error(frappe.get_traceback(), f"Error in Get sensor name Function: {e}")
        frappe.throw(_("Could not load the sensors for {0}.").format(vehicle))


def _get_sensor_session():
    """Return the stored Wialon session id for this page, logging in if there is none."""
    if not frappe.db.exists("Sessions Management", "Sensor Monitoring"):
        frappe.get_doc({
            "doctype": "Sessions Management",
            "session_name": "Sensor Monitoring",
        }).insert(ignore_permissions=True)

    sid = frappe.db.get_value("Sessions Management", "Sensor Monitoring", "session_id")
    if not sid:
        sid, gis_id = login()
        update_session_id("Sensor Monitoring", sid, gis_id)
    return sid


def _calc_last_message(sid, params):
    url = f"https://hst-api.wialon.com/wialon/ajax.html?svc=unit/calc_last_message&params={frappe.as_json(params)}&sid={sid}"
    return requests.post(url, timeout=30).json()


@frappe.whitelist()
def get_sensor_data(vehicle, sensors):
    try:
        # The browser sends the list as a JSON string; parse it so names are matched
        # exactly ("Fuel" must not also match "Fuel Level").
        sensors = frappe.parse_json(sensors) or []
        if isinstance(sensors, str):
            sensors = [sensors]

        vehicle_doc = frappe.get_doc("Vehicle", vehicle)
        selected = [row for row in vehicle_doc.custom_sensors if row.sensor_name in sensors]
        if not selected:
            return []

        matching_sensors = {
            row.id: {
                "name": row.sensor_name,
                "type": row.type,
                "mode": row.mode,
                "json": json.loads(row.custom_json) if row.custom_json else None,
            }
            for row in selected
        }

        params = {
            "unitId": vehicle_doc.custom_vehicle_id,
            "sensors": [row.id for row in selected],
        }

        sid = _get_sensor_session()
        data = _calc_last_message(sid, params)

        if isinstance(data, dict) and data.get("error") == 1:  # session expired
            sid, gis_id = login()
            update_session_id("Sensor Monitoring", sid, gis_id)
            data = _calc_last_message(sid, params)

        if not isinstance(data, dict) or "error" in data:
            frappe.throw(_("Wialon could not return the sensor values."))

        final_result = []
        for k, v in data.items():
            sens_data = matching_sensors.get(int(k))
            if not sens_data:
                continue

            no_value = v == -348201.3876  # Wialon's "no data" marker

            if sens_data["type"] == "custom":
                labels = sens_data["json"] or {}
                key = str(int(v)) if isinstance(v, float) and v.is_integer() else str(v)
                value = labels.get(key, "N/A") if not no_value else "N/A"
            else:
                value = f"{v} ({sens_data['mode']})" if not no_value else "N/A"

            final_result.append({"sensor": sens_data["name"], "value": value})

        return final_result

    except frappe.ValidationError:
        raise
    except Exception as e:
        frappe.log_error(frappe.get_traceback(), f"Error in Get Sensor data function: {e}")
        frappe.throw(_("Could not load sensor data. Please try again."))

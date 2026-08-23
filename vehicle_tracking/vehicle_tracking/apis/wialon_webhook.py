import frappe
import json
import urllib.parse

logger = frappe.logger("wialon_webhook",file_count=10)
logger.setLevel("INFO")

#######################################
# message format Required in wialon
# Local test URL : https://jed-dipyramidal-cora.ngrok-free.dev/api/method/vehicle_tracking.vehicle_tracking.apis.wialon_webhook.get_wialon_notifications
# name=%NOTIFICATION%&vehicle=%UNIT%&
# Text=%UNIT%: %LOSE_RESTORE%. At %POS_TIME% it moved with speed %SPEED% near '%LOCATION%'.%LAST_LOCATION%&
# trigger_time=%MSG_TIME%
#######################################

def parse_trigger_time(val):
    if not val:
        return None
    val_str = str(val).strip()
    if val_str.isdigit():
        try:
            timestamp = int(val_str)
            if len(val_str) >= 13:
                timestamp = timestamp / 1000.0
            from datetime import datetime
            return datetime.fromtimestamp(timestamp)
        except Exception:
            pass
    
    try:
        from frappe.utils import get_datetime
        return get_datetime(val_str)
    except Exception:
        return None

@frappe.whitelist(allow_guest=True)
def get_wialon_notifications():

    try:
        # Collect all expected parameters into one dict
        raw_trigger_time = frappe.form_dict.get("trigger_time")
        parsed_time = parse_trigger_time(raw_trigger_time)
        if not parsed_time:
            from frappe.utils import now_datetime
            parsed_time = now_datetime()

        data = {
            "name": frappe.form_dict.get("name"),
            "unit": frappe.form_dict.get("vehicle"),
            "text": frappe.form_dict.get("Text"),
            "msg_trigger_time": parsed_time,
        }

        frappe.publish_realtime(event='wialon_notification', message=data, user=None)

        existing = frappe.db.exists("Notifications Logs", {"name": data["name"]})

        if existing:
            notif_doc = frappe.get_doc("Notifications Logs", {"name": data["name"]})

        else:
            notif_doc = frappe.get_doc({
            "doctype": "Notifications Logs",
            "notification_name": data["name"],
            })
        
        notif_doc.append("notification_details", {
            "notification_name": data["name"],
            "vehicle_name": data["unit"],
            "notification_message": data["text"],
            "notification_trigger_time": data["msg_trigger_time"]
        })

        notif_doc.save(ignore_permissions=True)
        frappe.db.commit()

        # LOGIC FOR GEOFENCE ENTRY and EXIT OR VEHICLE STOPPAGE EMAIL NOTIFICATION
        # NEED TO ADD NOTIFICATIONS NAME IN LIST FOR WHICH NOTIFICATION ALERT MAIL HAS TO BE SENT
        if data['name'] in ['OUTSIDE GEOFENCES']:
            send_notification_mail(data['name'],data['text'])

    except Exception as e:
        frappe.log_error(title="Wialon Webhook Error", message=frappe.get_traceback())
        return {"status": "error", "message": str(e)}
    

def send_notification_mail(Notification,message):
    try:
        subject = f"Alert Notification Email"

        message = f"""
        {Notification} - {message}
        """
        # recipients can be static or fetched dynamically
        # recipients = ["kimi@sanskartechnolab.com"]
        recipients = ["s.darji@apex-steel.com", "s.kimeu@apex-steel.com"]

        frappe.sendmail(
            recipients=recipients,
            subject=subject,
            message=message
        )
    
    except Exception as e:
        frappe.log_error(title="Send Notification Email Error", message=frappe.get_traceback())
from django.conf import settings
from django.contrib.auth import get_user_model
from rest_framework.exceptions import PermissionDenied, APIException

def owner_id():
    raw = getattr(settings, 'DIC_GRATITUDE_OWNER_ID', '')
    if isinstance(raw, bool): return None
    try:
        result = int(raw)
        return result if result > 0 else None
    except (TypeError, ValueError):
        return None

def is_owner(user):
    return bool(owner_id() and user.is_authenticated and user.pk == owner_id()
                and user.is_active and user.is_staff and user.is_superuser)

def require_owner(user):
    if not is_owner(user):
        raise PermissionDenied('This workspace is unavailable.')

def require_configured():
    if not owner_id() or not get_user_model().objects.filter(pk=owner_id(), is_active=True,
                       is_staff=True,is_superuser=True).exists():
        exc = APIException('Night of Gratitude is currently unavailable.')
        exc.status_code = 503
        raise exc

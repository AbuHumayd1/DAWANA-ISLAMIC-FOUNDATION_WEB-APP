from django.contrib import admin
from .models import Category

# Metadata categories only. Presentation state/files can only be changed through
# application publication workflows, never arbitrary model-admin edits.
admin.site.register(Category)

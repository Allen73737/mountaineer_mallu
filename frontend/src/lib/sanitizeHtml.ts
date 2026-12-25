import DOMPurify from 'dompurify';

/**
 * Cleans rich text before it is rendered as HTML. Stories are written by members and opened by admins in an
 * editable HTML pane, so a script or event handler hidden in one would run with the admin's session.
 */
export const sanitizeHtml = (html: string) =>
    DOMPurify.sanitize(html || '', { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'] });

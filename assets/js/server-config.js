/* Where the Python model runs.
 *   null                             no server: every run uses the browser engine
 *   ''                               the server that also serves this page
 *   'https://model.example.org'      a server elsewhere. It has to be https, and its
 *                                    ALLOWED_ORIGINS has to name this website */
window.MODEL_SERVER = null;

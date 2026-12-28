/** Says, for as long as the window is open, where its document stands. */
export function OutsideBanner() {
  return (
    <div class="modal-banner modal-banner--warn outside-banner" role="status">
      Outside the conception, read-only. Its links to other files and its image files do not open
      here.
    </div>
  );
}

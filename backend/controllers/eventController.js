const supabase = require('../config/supabase');

// Get single event
const getEventById = async (req, res) => {
  try {
    const { id } = req.params;

    const { data: event, error } = await supabase
      .from('events')
      .select(`
        *,
        users(first_name, last_name, email),
        reviews(id, rating, review_text, users(first_name)),
        event_tiers(id, name, price, quantity_available, quantity_booked)
      `)
      .eq('id', id)
      .single();

    if (error) {
      return res.status(404).json({
        success: false,
        message: 'Event not found',
        error: error.message
      });
    }

    res.json({
      success: true,
      event: {
        ...event,
        tiers: event.event_tiers || []
      }
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      message: 'Error fetching event',
      error: err.message
    });
  }
};


/* Keep the complete main-branch implementations of:
   1. createEvent
   2. updateEvent
   3. deleteEvent
*/

// Keep the existing getEventById function above this section.

module.exports = {
  getEventById,
  createEvent,
  updateEvent,
  deleteEvent
};

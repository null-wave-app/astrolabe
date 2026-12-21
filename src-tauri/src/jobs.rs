use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Default)]
pub struct JobRegistry {
    jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl JobRegistry {
    pub fn start(&self, id: String) -> Arc<AtomicBool> {
        let token = Arc::new(AtomicBool::new(false));
        self.jobs.lock().unwrap().insert(id, token.clone());
        token
    }

    pub fn cancel(&self, id: &str) -> bool {
        let jobs = self.jobs.lock().unwrap();
        let Some(token) = jobs.get(id) else {
            return false;
        };
        token.store(true, Ordering::Relaxed);
        true
    }

    pub fn finish(&self, id: &str) {
        self.jobs.lock().unwrap().remove(id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_marks_only_the_matching_job() {
        let jobs = JobRegistry::default();
        let first = jobs.start("first".into());
        let second = jobs.start("second".into());

        assert!(jobs.cancel("first"));
        assert!(first.load(Ordering::Relaxed));
        assert!(!second.load(Ordering::Relaxed));
        assert!(!jobs.cancel("missing"));

        jobs.finish("first");
        assert!(!jobs.cancel("first"));
    }
}